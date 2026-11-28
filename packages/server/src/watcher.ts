import { watch, type FSWatcher } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import {
  INCOMPLETE_EXTENSIONS,
  isSample,
  VIDEO_EXTENSIONS,
  watchedFolders,
  type Config,
  type WatchConfig,
} from '@kinoshelf/core';
import type { Database } from '@kinoshelf/core';
import { READY_ENTRY, REVIEW_ENTRY, UNRECOGNIZED_ENTRY } from './entry-sql.js';

const DEFAULT_SETTLE_SECONDS = 30;
/** A missed event (a full inotify queue, a share) must not leave a file unseen for long. */
const SAFETY_SCAN_MS = 600_000;
/** Used when events cannot be had, and when a scan left files still settling. */
const FALLBACK_POLL_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * What the watcher runs with: the timings and `apply` are global (`watch:`), the folders are the
 * sources of the libraries that ask to be watched, each remembering its library.
 */
export interface WatcherSettings extends Omit<WatchConfig, 'folders'> {
  readonly folders: readonly string[];
  /** Folder → id of the library it feeds; a folder without one submits plain jobs. */
  readonly libraryIds?: ReadonlyMap<string, string>;
}

export function watcherSettings(config: Config): WatcherSettings | undefined {
  const folders = watchedFolders(config);
  if (folders.length === 0) {
    return undefined;
  }
  const { settleSeconds, pollSeconds, apply } = config.watch ?? {};
  return {
    ...(settleSeconds !== undefined && { settleSeconds }),
    ...(pollSeconds !== undefined && { pollSeconds }),
    ...(apply !== undefined && { apply }),
    folders,
    libraryIds: new Map(
      (config.libraries ?? []).filter((l) => l.watch === true).map((l) => [l.source, l.id]),
    ),
  };
}

export interface FolderStatus {
  readonly path: string;
  /** The library this folder is the source of. */
  readonly libraryId: string | null;
  /** False when the folder is missing or unreadable (an unmounted share, say). */
  readonly available: boolean;
  /**
   * Releases sent to the queue from this folder over the last 24 hours: the jobs made for what
   * lies under it (a scan of the whole folder is not one). Read from the jobs, not from what the
   * watcher remembers of files, which it forgets once a transfer has moved them.
   */
  readonly sentLastDay: number;
}

/** Arrival folders that are not watched: only a person's "check now" looks at them. */
export interface ManualFolders {
  readonly folders: readonly string[];
  readonly libraryIds: ReadonlyMap<string, string>;
  readonly apply: boolean;
}

const NO_MANUAL: ManualFolders = { folders: [], libraryIds: new Map(), apply: false };

/** The arrival folders (`into`) no library watches, which a manual scan still reads. */
export function manualFolders(config: Config): ManualFolders {
  const arrivals = (config.libraries ?? []).filter(({ into, watch }) => into && watch !== true);
  return {
    folders: arrivals.map(({ source }) => source),
    libraryIds: new Map(arrivals.map((l) => [l.source, l.id])),
    apply: config.watch?.apply ?? false,
  };
}

export interface WatchStatus {
  readonly enabled: boolean;
  /** A manual scan has a folder to look at: a watched one, or an arrival folder left unwatched. */
  readonly scannable: boolean;
  readonly mode: 'events' | 'poll';
  readonly folders: readonly FolderStatus[];
  /** Releases seen but not yet submitted: still being written, or settling. */
  readonly pending: number;
  /** When the last scan ended (any cause: event, periodic pass, a click), ISO 8601. */
  readonly lastScanAt: string | null;
  /** When the periodic pass runs next: the safety net, or the poll. `null` when stopped. */
  readonly nextScanAt: string | null;
  /** Seconds between two periodic passes. */
  readonly intervalSeconds: number | null;
}

export interface ScanResult {
  /** Jobs created by this scan. */
  readonly submitted: number;
  readonly pending: number;
}

export interface WatcherDeps {
  readonly database: Database;
  /** Queues the analysis of a path; the watcher never writes to the disk itself. */
  readonly submit: (path: string, apply: boolean, libraryId?: string) => void;
  readonly log: { warn(message: string): void };
  /** Replaced in tests. */
  readonly now?: () => number;
}

interface VideoFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}

/** One release: a folder under the watched one, or a file lying directly in it. */
interface Release {
  readonly path: string;
  readonly videos: VideoFile[];
  incomplete: boolean;
}

/**
 * Submits what lands in folders that only hold finished downloads. The disk is not polled by
 * default: the kernel's change notifications only wake a scan, which then judges completeness
 * itself, since an event says something moved, not that it is finished. A release is submitted
 * once all its files have stayed unchanged for `settleSeconds` and none carries an incomplete
 * suffix; `scan({ force: true })` skips the wait, for a person who knows it is done.
 *
 * Meant for the folder a client moves completed downloads to. Pointed at the live download folder
 * it cannot tell a stalled torrent from a finished one.
 */
export class FolderWatcher {
  private config: WatcherSettings | undefined;
  private manual: ManualFolders = NO_MANUAL;
  private watchers: FSWatcher[] = [];
  private timer: NodeJS.Timeout | undefined;
  private safetyTimer: NodeJS.Timeout | undefined;
  private wake: NodeJS.Timeout | undefined;
  private polling = false;
  private chain: Promise<unknown> = Promise.resolve();
  private available = new Map<string, boolean>();
  private pending = 0;
  private lastScan: number | undefined;
  /** The periodic pass: its period and when it fires next (timers do not say). */
  private period: { ms: number; next: number } | undefined;

  constructor(private readonly deps: WatcherDeps) {}

  /**
   * (Re)starts with the given settings; none (or no folder) stops it. `manual` are the arrival
   * folders nobody watches: they are scanned only when a person asks.
   */
  configure(config: WatcherSettings | undefined, manual: ManualFolders = NO_MANUAL): void {
    this.halt();
    this.config = config;
    this.manual = manual;
    this.available = new Map();
    if (!config) {
      this.pending = 0;
      this.lastScan = undefined;
      return;
    }
    const pollMs = (config.pollSeconds ?? 0) * 1000;
    if (pollMs > 0) {
      this.polling = true;
      this.timer = this.every(pollMs);
    } else {
      this.listen(config);
      this.safetyTimer = this.every(SAFETY_SCAN_MS);
    }
    // What arrived while the server was down.
    void this.scan();
  }

  status(): WatchStatus {
    return {
      enabled: this.config !== undefined,
      scannable: this.config !== undefined || this.manual.folders.length > 0,
      mode: this.polling ? 'poll' : 'events',
      folders: (this.config?.folders ?? []).map((path) => ({
        path,
        libraryId: this.config?.libraryIds?.get(path) ?? null,
        available: this.available.get(path) ?? false,
        sentLastDay: this.sentSince(path, this.now() - DAY_MS),
      })),
      pending: this.pending,
      lastScanAt: this.lastScan === undefined ? null : new Date(this.lastScan).toISOString(),
      nextScanAt: this.period ? new Date(this.period.next).toISOString() : null,
      intervalSeconds: this.period ? this.period.ms / 1000 : null,
    };
  }

  private sentSince(folder: string, since: number): number {
    const [from, to] = below(folder);
    return (
      this.deps.database
        .prepare<[string, string, string], { n: number }>(
          'SELECT COUNT(*) AS n FROM jobs WHERE path >= ? AND path < ? AND rescan = 0 AND created_at >= ?',
        )
        .get(from, to, new Date(since).toISOString())?.n ?? 0
    );
  }

  /** A periodic scan that remembers when it fires next, which `status` reports. */
  private every(ms: number): NodeJS.Timeout {
    // The periodic pass is the one the person can wait for: the fallback poll (below) replaces
    // the safety net only when it is the faster one.
    if (this.period === undefined || ms < this.period.ms) {
      this.period = { ms, next: this.now() + ms };
    }
    return setInterval(() => {
      if (this.period?.ms === ms) {
        this.period.next = this.now() + ms;
      }
      void this.scan();
    }, ms).unref();
  }

  /** One scan at a time: two at once would submit the same release twice. */
  scan(options: { force?: boolean; all?: boolean } = {}): Promise<ScanResult> {
    const run = this.chain.then(() =>
      this.scanFolders(options.force === true || options.all === true, options.all === true),
    );
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Waits for the scan in progress; for tests and shutdown. */
  async idle(): Promise<void> {
    await this.chain;
  }

  stop(): void {
    this.halt();
    this.config = undefined;
    this.manual = NO_MANUAL;
  }

  private halt(): void {
    for (const watcher of this.watchers.splice(0)) {
      watcher.close();
    }
    clearInterval(this.timer);
    clearInterval(this.safetyTimer);
    clearTimeout(this.wake);
    this.timer = this.safetyTimer = this.wake = undefined;
    this.polling = false;
    this.period = undefined;
  }

  /** A burst of events (a release being written) leads to one scan, once it goes quiet. */
  private schedule(delayMs: number): void {
    clearTimeout(this.wake);
    this.wake = setTimeout(() => void this.scan(), delayMs).unref();
  }

  private listen(config: WatcherSettings): void {
    const quiet = Math.max(1, config.settleSeconds ?? DEFAULT_SETTLE_SECONDS) * 1000;
    for (const folder of config.folders) {
      try {
        const watcher = watch(folder, { recursive: true }, () => {
          this.schedule(quiet);
        });
        watcher.on('error', () => {
          this.fallBackToPolling(folder);
        });
        this.watchers.push(watcher);
      } catch {
        // Missing folder, or no inotify watch left: scanning still works.
        this.fallBackToPolling(folder);
      }
    }
  }

  private fallBackToPolling(folder: string): void {
    if (this.timer) {
      return;
    }
    this.deps.log.warn(`Cannot watch ${folder} for changes: scanning it every minute instead.`);
    this.timer = this.every(FALLBACK_POLL_MS);
  }

  private async scanFolders(force: boolean, all: boolean): Promise<ScanResult> {
    const config = this.config;
    let submitted = 0;
    let pending = 0;
    // The events and the periodic pass never look at an unwatched folder; a person's click does.
    const targets: { folder: string; settings: WatcherSettings }[] = [];
    if (config) {
      targets.push(...config.folders.map((folder) => ({ folder, settings: config })));
    }
    if (force) {
      const { folders, libraryIds, apply } = this.manual;
      const settings: WatcherSettings = {
        ...(config ?? {}),
        folders,
        libraryIds,
        apply: config?.apply ?? apply,
      };
      targets.push(...folders.map((folder) => ({ folder, settings })));
    }
    for (const { folder, settings } of targets) {
      const result = await this.scanFolder(folder, settings, force, all);
      submitted += result.submitted;
      pending += result.pending;
    }
    this.pending = pending;
    this.lastScan = this.now();
    // Files still settling are not announced by any event: look again once they might be done.
    if (pending > 0 && !this.polling) {
      this.schedule(Math.max(5, config?.settleSeconds ?? DEFAULT_SETTLE_SECONDS) * 1000);
    }
    return { submitted, pending };
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async scanFolder(
    folder: string,
    config: WatcherSettings,
    force: boolean,
    all: boolean,
  ): Promise<ScanResult> {
    const releases = await collect(folder);
    this.available.set(folder, releases !== undefined);
    // An unreadable folder says nothing about what is in it: keep what was recorded.
    if (!releases) {
      return { submitted: 0, pending: 0 };
    }

    const settleMs = (config.settleSeconds ?? DEFAULT_SETTLE_SECONDS) * 1000;
    const now = this.now();
    const known = this.knownFiles(folder);
    // Someone who asks for a scan wants what is not queued: a file remembered while its job was
    // since deleted (history cleared) would otherwise stay unreachable until its date changes.
    // `all` starts over (the libraries were emptied, say): what only waits on the disk is analysed
    // again, and just what a job is working on or a person still has to settle is left alone.
    const queued = all ? this.busyPaths(folder) : force ? this.queuedPaths(folder) : undefined;
    let submitted = 0;
    let pending = 0;
    const seen: VideoFile[] = [];

    for (const release of releases.values()) {
      seen.push(...release.videos);
      const fresh = release.videos.filter(
        (file) =>
          !known.has(key(file)) ||
          (queued !== undefined && !queued.has(release.path) && !queued.has(file.path)),
      );
      if (fresh.length === 0) {
        continue;
      }
      const settled = release.videos.every((file) => now - file.mtimeMs >= settleMs);
      if (release.incomplete || (!force && !settled)) {
        pending++;
        continue;
      }
      // A release already submitted and then completed with more files: only the new ones.
      const paths =
        fresh.length === release.videos.length ? [release.path] : fresh.map((f) => f.path);
      for (const path of paths) {
        this.deps.submit(path, config.apply ?? false, config.libraryIds?.get(folder));
        submitted++;
      }
      this.remember(fresh);
    }

    this.forget(folder, seen);
    return { submitted, pending };
  }

  private knownFiles(folder: string): Set<string> {
    const rows = this.deps.database
      .prepare<[string, string], { path: string; size: number; mtime_ms: number }>(
        'SELECT path, size, mtime_ms FROM watched_files WHERE path >= ? AND path < ?',
      )
      .all(...below(folder));
    return new Set(rows.map((row) => `${row.path}\0${row.size}\0${row.mtime_ms}`));
  }

  private queuedPaths(folder: string): Set<string> {
    const rows = this.deps.database
      .prepare<[string, string], { path: string }>(
        'SELECT DISTINCT path FROM jobs WHERE path >= ? AND path < ?',
      )
      .all(...below(folder));
    return new Set(rows.map((row) => row.path));
  }

  /** Paths a job is queued or running on, and files already waiting in the arrivals. */
  private busyPaths(folder: string): Set<string> {
    const [from, to] = below(folder);
    const jobs = this.deps.database
      .prepare<[string, string], { path: string }>(
        "SELECT DISTINCT path FROM jobs WHERE status IN ('queued', 'running') AND path >= ? AND path < ?",
      )
      .all(from, to);
    const entries = this.deps.database
      .prepare<[string, string], { path: string }>(
        `SELECT DISTINCT path FROM job_entries
         WHERE (${READY_ENTRY} OR ${REVIEW_ENTRY} OR ${UNRECOGNIZED_ENTRY}) AND path >= ? AND path < ?`,
      )
      .all(from, to);
    return new Set([...jobs, ...entries].map((row) => row.path));
  }

  private remember(files: readonly VideoFile[]): void {
    const insert = this.deps.database.prepare(
      'INSERT OR IGNORE INTO watched_files (path, size, mtime_ms, submitted_at) VALUES (?, ?, ?, ?)',
    );
    const at = new Date(this.now()).toISOString();
    this.deps.database.transaction(() => {
      for (const file of files) {
        insert.run(file.path, file.size, file.mtimeMs, at);
      }
    })();
  }

  /** Rows for files that are gone (moved by the transfer, deleted) would only pile up. */
  private forget(folder: string, present: readonly VideoFile[]): void {
    const here = new Set(present.map(key));
    const rows = this.deps.database
      .prepare<[string, string], { path: string; size: number; mtime_ms: number }>(
        'SELECT path, size, mtime_ms FROM watched_files WHERE path >= ? AND path < ?',
      )
      .all(...below(folder));
    const drop = this.deps.database.prepare(
      'DELETE FROM watched_files WHERE path = ? AND size = ? AND mtime_ms = ?',
    );
    this.deps.database.transaction(() => {
      for (const row of rows) {
        if (!here.has(`${row.path}\0${row.size}\0${row.mtime_ms}`)) {
          drop.run(row.path, row.size, row.mtime_ms);
        }
      }
    })();
  }
}

const key = (file: VideoFile): string => `${file.path}\0${file.size}\0${file.mtimeMs}`;

/**
 * The bounds of the paths under `folder`: a range an index can serve, unlike `LIKE` (which also
 * ignores case). `0` is the character right after `/`.
 */
const below = (folder: string): [string, string] => [`${folder}/`, `${folder}0`];

/**
 * Releases under `folder`, or `undefined` when it cannot be read. Hidden entries and symbolic
 * links are skipped, as everywhere else.
 */
async function collect(folder: string): Promise<Map<string, Release> | undefined> {
  const root = folder.replace(/[\\/]+$/, '');
  const releases = new Map<string, Release>();
  try {
    await walk(root, root, releases);
  } catch {
    return undefined;
  }
  return releases;
}

/** Files stat-ed at once: a share answers each one slowly, but it answers several together. */
const STATS_AT_ONCE = 32;

async function walk(
  root: string,
  directory: string,
  releases: Map<string, Release>,
): Promise<void> {
  const videos: { release: Release; path: string }[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(root, path, releases);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const segments = relative(root, path).split(sep);
    const releasePath = segments.length === 1 ? path : join(root, segments[0] ?? '');
    let release = releases.get(releasePath);
    if (!release) {
      release = { path: releasePath, videos: [], incomplete: false };
      releases.set(releasePath, release);
    }
    const extension = extname(path).slice(1).toLowerCase();
    if (INCOMPLETE_EXTENSIONS.includes(extension)) {
      release.incomplete = true;
    } else if (VIDEO_EXTENSIONS.includes(extension) && !isSample(path)) {
      videos.push({ release, path });
    }
  }
  for (let start = 0; start < videos.length; start += STATS_AT_ONCE) {
    const infos = await Promise.all(
      videos.slice(start, start + STATS_AT_ONCE).map(async ({ release, path }) => {
        try {
          const info = await stat(path);
          return { release, path, size: info.size, mtimeMs: Math.trunc(info.mtimeMs) };
        } catch {
          // Gone between the listing and the stat: the next scan will tell.
          release.incomplete = true;
          return undefined;
        }
      }),
    );
    for (const info of infos) {
      info?.release.videos.push({ path: info.path, size: info.size, mtimeMs: info.mtimeMs });
    }
  }
}
