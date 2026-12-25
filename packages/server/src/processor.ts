import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Database } from '@kinoshelf/core';
import { defaultLanguageOf } from './settings.js';
import {
  libraryProfile,
  analyze,
  discoverVideos,
  type SkippedVideo,
  GuessitParser,
  KinoshelfError,
  libraryOverrides,
  madeByUs,
  resolveSettings,
  SqliteJournal,
  type Config,
  type MetadataProvider,
} from '@kinoshelf/core';
import { tmdbUsageOf } from './tmdb-usage.js';
import { imdbRatingsOf, withImdbRatings } from './imdb-ratings.js';
import { RequestPool, SqliteHttpCache, tmdbFromEnv } from '@kinoshelf/provider-tmdb';
import { CollectionStore } from './collections.js';
import { ManualMatches, pathsOf, sameWork } from './manual-matches.js';
import { IgnoredFiles } from './ignored-files.js';
import type { Job, ProcessedJob } from './jobs.js';
import {
  probeClues,
  probePictureSize,
  probeTraits,
  storedTraitReader,
  type ClueReader,
  type SizeReader,
  type TraitReader,
} from './probe.js';
import { LibraryItemStore } from './library-items.js';
import type { ProgressTracker } from './progress.js';

export interface ProcessorDeps {
  readonly config: Config;
  readonly configDir: string;
  readonly database: Database;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Replaces TMDB, for tests. */
  readonly createProvider?: (options: { language: string }) => MetadataProvider;
  /** Replaces `ffprobe` for the size of a file whose name says none, for tests. */
  readonly sizeReader?: SizeReader;
  /** Replaces `ffprobe` for a name that uses the codecs or the HDR of the file, for tests. */
  readonly traitReader?: TraitReader;
  /** Replaces `ffprobe` for the title and length of a special whose name gives no number, for tests. */
  readonly clueReader?: ClueReader;
  /** Told where each analysis is; none for the CLI and the tests that do not look. */
  readonly progress?: ProgressTracker;
  /** Told of a folder a scan had to leave out because it could not be read. */
  readonly onUnreadable?: (path: string, error: unknown) => void;
  /** Told of a video left out for being far smaller than its siblings. */
  readonly onSkipped?: (video: SkippedVideo) => void;
}

/**
 * parse → match → plan for the path of a job. Read-only: executing the plan is a separate,
 * explicit step, so nothing touches the disk without having been validated.
 */
/**
 * How to read a size from a file, or nothing when the settings turned it off. Read on each call:
 * the configuration is updated in place, so a change applies to the next analysis.
 */
export function sizeReaderOf(
  deps: Pick<ProcessorDeps, 'config' | 'sizeReader'>,
): SizeReader | undefined {
  return deps.config.detectPictureSize === false
    ? undefined
    : (deps.sizeReader ?? probePictureSize);
}

/** The `sizeOf` option of the core, when the settings allow reading a size. */
export function withSizeReader(deps: Pick<ProcessorDeps, 'config' | 'sizeReader'>): {
  sizeOf?: SizeReader;
} {
  const sizeOf = sizeReaderOf(deps);
  return sizeOf ? { sizeOf } : {};
}

/** One store per database: building it registers an SQL function, and only its reads are wanted. */
const stores = new WeakMap<Database, LibraryItemStore>();
const storeOf = (database: Database): LibraryItemStore => {
  let store = stores.get(database);
  if (!store) {
    store = new LibraryItemStore(database);
    stores.set(database, store);
  }
  return store;
};

/**
 * The `traitsOf` option of the core: a library whose names use `{audioCodec}`, `{videoCodec}` or
 * `{hdr}` needs the file read to be named, whatever `detectPictureSize` says (that one only decides
 * on a size the owner may give by hand). What the library's background probe already stored for the
 * file is used while it is still true of it (`storedTraitReader`); `libraryId` is the library the
 * file lies in, none for a path sent by hand.
 */
export function withTraitReader(
  deps: Pick<ProcessorDeps, 'traitReader' | 'database'>,
  libraryId?: string | null,
): { traitsOf: TraitReader } {
  return {
    traitsOf: storedTraitReader(
      deps.traitReader ? undefined : storeOf(deps.database),
      libraryId,
      deps.traitReader ?? probeTraits,
    ),
  };
}

export function createProcessor(
  deps: ProcessorDeps,
): (job: Job, signal?: AbortSignal) => Promise<ProcessedJob> {
  return async (job, signal) => {
    deps.progress?.start(job.id);
    try {
      return await process(deps, job, signal);
    } finally {
      deps.progress?.finish(job.id);
    }
  };
}

async function process(
  deps: ProcessorDeps,
  job: Job,
  signal: AbortSignal | undefined,
): Promise<ProcessedJob> {
  let isFile: boolean;
  try {
    isFile = (await stat(job.path)).isFile();
  } catch {
    throw new KinoshelfError('discover.not-found', { path: job.path });
  }

  // The library's own profile, mode, threshold and destinations over the global ones. A release
  // its watched folder submitted is read against the library's source: the in-place case
  // (source = destination) must not depend on which sub-folder arrived. A library removed since
  // the job was queued leaves the global settings.
  const library = deps.config.libraries?.find(({ id }) => id === job.libraryId);
  const settings = resolveSettings(
    library ? libraryOverrides(library, deps.config.libraries ?? []) : {},
    deps.config,
    {
      source: library ? library.source : job.path,
      sourceIsFile: library ? false : isFile,
      defaultToSource: false,
      defaultMetadataLanguage: defaultMetadataLanguage(deps),
    },
  );

  const progress = deps.progress;
  // A scan of a whole source holds releases side by side; a path sent by hand (or by the watcher)
  // is one release itself.
  const splitReleases = library !== undefined && resolve(job.path) === resolve(library.source);
  // The videos set aside by hand stay out: a special no provider knows would wait again otherwise.
  const ignored = new IgnoredFiles(deps.database).paths();
  const found = await discoverVideos(
    job.path,
    undefined,
    (found) => {
      progress?.found(job.id, found);
    },
    {
      splitReleases,
      // A folder of the library read alone is parsed as it would be inside a scan of the source.
      ...(library && job.rescan && { parserRoot: library.source }),
      ...(deps.onUnreadable && { onUnreadable: deps.onUnreadable }),
      ...(deps.onSkipped && { onSkipped: deps.onSkipped }),
      ...(signal && { signal }),
    },
  );
  const files = found.filter(({ path }) => !ignored.has(path));
  progress?.discovered(job.id, files.length);
  const journal = new SqliteJournal(deps.database);
  const collections = new CollectionStore(deps.database);
  const manual = new ManualMatches(deps.database);
  const analysis = await analyze(files, {
    parser: new GuessitParser(),
    ...(signal && { signal }),
    provider: makeProvider(deps, settings.metadataLanguage),
    profile: settings.profile,
    destinationRoot: settings.destinations,
    mode: settings.mode,
    onParsing: (done, total) => {
      progress?.parsed(job.id, done, total);
    },
    onMatching: () => {
      progress?.identifying(job.id);
    },
    onProgress: (done, total, file) => {
      progress?.identified(job.id, done, total, file.displayPath);
    },
    onPlanning: () => {
      progress?.planning(job.id);
    },
    ...(job.candidate && { forced: job.candidate }),
    remembered: (path) => manual.recall(path),
    rememberedEpisode: (path) => manual.recallEpisode(path),
    cluesOf: deps.clueReader ?? probeClues,
    ...(settings.threshold !== undefined && { matching: { threshold: settings.threshold } }),
    ...withSizeReader(deps),
    ...withTraitReader(deps, job.libraryId),
    madeByUs: (path) => madeByUs(journal, path),
    // What the owner decided for a movie outlives the provider's record, which a scan rewrites.
    collectionOverride: (candidate) => collections.override(job.libraryId, candidate.id.id),
  });
  for (const entry of analysis.entries) {
    if (entry.outcome.status === 'matched' && entry.outcome.best.candidate.kind === 'movie') {
      collections.record(entry.outcome.best.candidate.id.id, entry.collection);
    }
    // A match corrected by hand holds for the next scans, as a validation does.
    if (
      job.candidate &&
      entry.outcome.status === 'matched' &&
      sameWork(entry.outcome.best.candidate, job.candidate)
    ) {
      manual.remember(pathsOf(entry.file.path, entry.item), job.candidate);
    }
  }
  return {
    analysis,
    settings: {
      profile: libraryProfile(library, deps.config),
      mode: settings.mode,
      destinationRoot: settings.destinations,
    },
  };
}

/**
 * What every provider of a database shares: the cache (its table is created once) and the
 * request pool, so that a provider made per call neither multiplies the limit nor repeats a
 * request already in flight.
 */
const shared = new WeakMap<Database, { cache: SqliteHttpCache; pool: RequestPool }>();

/**
 * Language asked of TMDB when no setting names one: `KINOSHELF_METADATA_LANGUAGE`, else the locale
 * as the server detects it (config, `KINOSHELF_LOCALE`, then LANG).
 */
export function defaultMetadataLanguage(deps: ProcessorDeps): string {
  return defaultLanguageOf(deps.config.locale, deps.env);
}

export function makeProvider(deps: ProcessorDeps, language: string): MetadataProvider {
  const provider = deps.createProvider ? deps.createProvider({ language }) : tmdbOf(deps, language);
  // Opt-in, read at each call: the configuration is updated in place.
  return deps.config.imdbRatings
    ? withImdbRatings(provider, imdbRatingsOf(deps.database))
    : provider;
}

function tmdbOf(deps: ProcessorDeps, language: string): MetadataProvider {
  let common = shared.get(deps.database);
  if (!common) {
    common = { cache: new SqliteHttpCache(deps.database), pool: new RequestPool() };
    shared.set(deps.database, common);
  }
  return tmdbFromEnv({
    env: deps.env,
    config: deps.config,
    configDir: deps.configDir,
    language,
    cache: common.cache,
    pool: common.pool,
    usage: tmdbUsageOf(deps.database),
  });
}
