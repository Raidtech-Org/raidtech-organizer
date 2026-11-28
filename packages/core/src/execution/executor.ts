import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { KinoshelfError } from '../errors.js';
import type { ErrorInfo } from '../types/errors.js';
import type { FileIdentity, Journal, JournalEntry } from '../types/journal.js';
import type {
  DownloadOperation,
  Operation,
  OperationResult,
  TransferOperation,
  WriteFileOperation,
} from '../types/operation.js';
import type { BatchResult, ItemResult, Plan, PlanItem } from '../types/plan.js';
import { isInside, madeByUs, pruneVacated, rootsOf } from './prune.js';
import { backupAndReplace } from './replace.js';
import { fetchImage as defaultFetchImage, MAX_IMAGE_BYTES, type ImageFetcher } from './download.js';
import {
  copyAtomic,
  describeFsError,
  ensureDirectory,
  removeEmptyDirectories,
  exists,
  hardlinkFile,
  moveFile,
  nearestExistingDevice,
  writeAtomic,
} from './fs-ops.js';

export interface ExecuteOptions {
  readonly journal: Journal;
  /** Checks every precondition and reports what would happen, without writing anything. */
  readonly dryRun?: boolean;
  /**
   * The id of the batch, when the caller wants to record it before the first transfer (a crash
   * then leaves a trace of which batch was running). Defaults to a fresh one.
   */
  readonly batchId?: string;
  /**
   * Called as soon as an item is done, its transfers already journaled. A caller keeping its own
   * records (the server) updates them here, so after a crash they are in step with the journal
   * except for the item in flight.
   */
  readonly onItem?: (result: ItemResult) => void;
  /** Fetches the bytes of a `download` operation; defaults to the global `fetch` with guards. */
  readonly fetchImage?: ImageFetcher;
  /**
   * Where a file a plan replaces (`replace` of a `write-file` or a `download`) is kept, so undo can
   * bring it back. Without it, such a file is never touched: the operation is skipped as taken.
   */
  readonly backupDir?: string;
  readonly newId?: () => string;
  readonly now?: () => Date;
}

type Outcome =
  | {
      readonly status: 'done';
      readonly createdDirectories?: readonly string[];
      /** The file this one took the place of, in `backupDir`. */
      readonly backup?: string;
    }
  | { readonly status: 'skipped' | 'failed'; readonly error: ErrorInfo };

/**
 * What would stop this transfer right now. Run again just before writing: the plan may be
 * old, and a destination can appear in between, which must never be overwritten. A file that
 * may only be renamed (`renameOnly`) is held to the same device as a hardlink is; `moveFile`
 * checks again, since two mounts of one filesystem share a `dev` and still refuse the link.
 */
async function precondition(
  operation: TransferOperation,
  renameOnly: boolean,
): Promise<ErrorInfo | 'exists' | null> {
  if (!(await exists(operation.source))) {
    return { code: 'source.missing', params: { path: operation.source } };
  }
  if (await exists(operation.destination)) {
    return 'exists';
  }
  if (operation.mode === 'hardlink' || renameOnly) {
    const [source, device] = await Promise.all([
      stat(operation.source),
      nearestExistingDevice(dirname(operation.destination)),
    ]);
    if (device !== undefined && device !== source.dev) {
      return {
        code: operation.mode === 'hardlink' ? 'hardlink.cross-device' : 'move.cross-device',
        params: { source: operation.source, destination: operation.destination },
      };
    }
  }
  return null;
}

/**
 * `renameOnly`: the source is already in the library, so a move must stay a rename (see
 * `MoveOptions.sameDevice`). An arrival from another volume is still copied then deleted.
 */
async function transfer(
  operation: TransferOperation,
  dryRun: boolean,
  renameOnly: boolean,
): Promise<Outcome> {
  const blocker = await precondition(operation, renameOnly);
  if (blocker === 'exists') {
    return {
      status: 'skipped',
      error: { code: 'destination.exists', params: { path: operation.destination } },
    };
  }
  if (blocker) {
    return { status: 'failed', error: blocker };
  }
  if (dryRun) {
    return { status: 'done' };
  }

  let createdDirectories: string[] = [];
  try {
    createdDirectories = await ensureDirectory(dirname(operation.destination));
    switch (operation.mode) {
      case 'copy':
        await copyAtomic(operation.source, operation.destination);
        break;
      case 'hardlink':
        await hardlinkFile(operation.source, operation.destination);
        break;
      case 'move':
        await moveFile(operation.source, operation.destination, { sameDevice: renameOnly });
        break;
    }
    return { status: 'done', createdDirectories };
  } catch (error) {
    await removeEmptyDirectories(createdDirectories);
    if (error instanceof KinoshelfError && error.info.code === 'destination.exists') {
      return { status: 'skipped', error: error.info };
    }
    return { status: 'failed', error: describeFsError(error, operation.destination).info };
  }
}

/**
 * Publishes a file Kinoshelf makes (NFO) or fetches (artwork) next to a video. The destination
 * is checked before the bytes are produced and again at publication (`link` fails on EEXIST), so
 * nothing the user has is ever replaced, and a failed fetch creates no directory.
 */
async function createFile(
  operation: WriteFileOperation | DownloadOperation,
  options: ExecuteOptions,
): Promise<Outcome> {
  const { destination } = operation;
  const taken: Outcome = {
    status: 'skipped',
    error: { code: 'destination.exists', params: { path: destination } },
  };
  // A file Kinoshelf wrote earlier and nobody touched since may be replaced when the plan says so
  // (a work matched again): checked here too, right before writing, as the plan may be old.
  const replacing =
    operation.replace === true &&
    options.backupDir !== undefined &&
    (await exists(destination)) &&
    (await madeByUs(options.journal, destination));
  if (!replacing && (await exists(destination))) {
    return taken;
  }
  if (options.dryRun) {
    return { status: 'done' };
  }

  let data: string | Uint8Array;
  if (operation.type === 'write-file') {
    data = operation.content;
  } else {
    try {
      data = await (options.fetchImage ?? defaultFetchImage)(operation.url);
    } catch (error) {
      return {
        status: 'failed',
        error:
          error instanceof KinoshelfError
            ? error.info
            : {
                code: 'execute.download-failed',
                params: { url: operation.url, status: 'network' },
              },
      };
    }
    if (data.length > MAX_IMAGE_BYTES) {
      return {
        status: 'failed',
        error: {
          code: 'execute.download-too-large',
          params: { url: operation.url, max: MAX_IMAGE_BYTES },
        },
      };
    }
  }

  if (replacing) {
    try {
      return {
        status: 'done',
        backup: await backupAndReplace(destination, data, options.backupDir),
      };
    } catch (error) {
      return { status: 'failed', error: describeFsError(error, destination).info };
    }
  }

  let createdDirectories: string[] = [];
  try {
    createdDirectories = await ensureDirectory(dirname(destination));
    await writeAtomic(destination, data);
    return { status: 'done', createdDirectories };
  } catch (error) {
    await removeEmptyDirectories(createdDirectories);
    if (error instanceof KinoshelfError && error.info.code === 'destination.exists') {
      return { status: 'skipped', error: error.info };
    }
    return { status: 'failed', error: describeFsError(error, destination).info };
  }
}

/** What undo will compare the file with; nothing when it cannot be read (undo then trusts it). */
async function identityOf(path: string): Promise<FileIdentity | undefined> {
  try {
    const { size, mtimeMs } = await stat(path);
    return { size, mtimeMs };
  } catch {
    return undefined;
  }
}

function journalEntry(
  operation: Operation,
  base: { id: string; batchId: string; at: string; createdDirectories: readonly string[] },
  backup?: string,
): JournalEntry {
  if (backup !== undefined && operation.type !== 'transfer') {
    return {
      ...base,
      kind: 'replaced',
      source: operation.type === 'download' ? operation.url : '',
      destination: operation.destination,
      backup,
    };
  }
  switch (operation.type) {
    case 'transfer':
      return {
        ...base,
        kind: 'transfer',
        source: operation.source,
        destination: operation.destination,
        mode: operation.mode,
      };
    case 'write-file':
      return { ...base, kind: 'generated', source: '', destination: operation.destination };
    case 'download':
      return {
        ...base,
        kind: 'downloaded',
        source: operation.url,
        destination: operation.destination,
      };
  }
}

async function runItem(
  plan: Plan,
  item: PlanItem,
  batchId: string,
  options: ExecuteOptions,
  newId: () => string,
  now: () => Date,
): Promise<ItemResult> {
  const dryRun = options.dryRun ?? false;
  const results: OperationResult[] = [];
  const vacated = new Set<string>();
  const roots = rootsOf(plan.destinationRoot);
  let mainDone = true;

  for (const operation of item.operations) {
    let outcome: Outcome;
    const isMain = operation.type === 'transfer' && operation.role === 'main';
    if (!isMain && !mainDone) {
      // A subtitle, NFO or poster without its video would be an orphan.
      outcome = { status: 'skipped', error: { code: 'main-not-done' } };
    } else if (operation.type === 'transfer') {
      const renameOnly = operation.mode === 'move' && isInside(operation.source, roots);
      outcome = await transfer(operation, dryRun, renameOnly);
    } else {
      // Failing or skipping here never touches `mainDone`: the video stays where it arrived.
      outcome = await createFile(operation, options);
    }

    if (isMain && outcome.status !== 'done') {
      mainDone = false;
    }
    if (outcome.status === 'done') {
      if (!dryRun) {
        const identity = await identityOf(operation.destination);
        options.journal.record({
          ...journalEntry(
            operation,
            {
              id: newId(),
              batchId,
              at: now().toISOString(),
              createdDirectories: outcome.createdDirectories ?? [],
            },
            outcome.backup,
          ),
          ...(identity && { identity }),
        });
      }
      if (!dryRun && operation.type === 'transfer' && operation.mode === 'move') {
        vacated.add(dirname(operation.source));
      }
      results.push({ operation, status: 'done' });
    } else {
      results.push({ operation, status: outcome.status, error: outcome.error });
    }
  }
  if (vacated.size > 0) {
    // A relayout (another profile) leaves the old folders with only the NFO and artwork we wrote.
    await pruneVacated([...vacated], plan.destinationRoot, options.journal);
  }
  return {
    itemId: item.id,
    results,
    ...(item.leftBehind && item.leftBehind.length > 0 && { leftBehind: item.leftBehind }),
  };
}

/**
 * Runs the `ready` items of a plan. Items that are `in-place` or in `conflict` are reported
 * with no result and never touched. One failing item does not stop the others. Every
 * transfer is journaled as soon as it is done, so a crash still leaves an undoable trace.
 */
export async function executePlan(plan: Plan, options: ExecuteOptions): Promise<BatchResult> {
  const newId = options.newId ?? randomUUID;
  const now = options.now ?? ((): Date => new Date());
  const batchId = options.batchId ?? newId();

  const items: ItemResult[] = [];
  for (const item of plan.items) {
    const result =
      item.status === 'ready'
        ? await runItem(plan, item, batchId, options, newId, now)
        : { itemId: item.id, results: [] };
    items.push(result);
    options.onItem?.(result);
  }
  return { batchId, planId: plan.id, dryRun: options.dryRun ?? false, items };
}
