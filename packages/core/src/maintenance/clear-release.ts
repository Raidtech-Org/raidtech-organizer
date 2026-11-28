import { rmdir } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { describeFsError } from '../execution/fs-ops.js';
import { isSample, VIDEO_EXTENSIONS } from '../pipeline/discover.js';
import type { ErrorInfo } from '../types/errors.js';
import type { Journal } from '../types/journal.js';
import { takeOut } from './tidy-orphans.js';
import { readTree, type Folder } from './tidy-report.js';

/**
 * What a download client writes while a file is still coming (qBittorrent's `.!qB`, JDownloader's
 * and browsers' `.part`…): a folder holding one is never complete, so nothing in it is touched.
 */
export const INCOMPLETE_EXTENSIONS: readonly string[] = [
  '!qb',
  'part',
  'crdownload',
  'tmp',
  '!ut',
  'bc!',
  'aria2',
];

/**
 * - `cleared`: its `files` were set aside and the folder removed.
 * - `kept`: left as it was. `videos`: a video is still there (one left to validate, or the release
 *   was copied, not moved); `incomplete`: still downloading; `unreadable`: a link or a folder that
 *   cannot be read below it; `missing`: nothing there any more.
 * - `failed`: stopped partway; what `moved` is journaled and the batch's undo brings it back.
 */
export type ClearedRelease =
  | { readonly status: 'cleared'; readonly files: number }
  | {
      readonly status: 'kept';
      readonly reason: 'videos' | 'incomplete' | 'unreadable' | 'missing';
    }
  | { readonly status: 'failed'; readonly moved: number; readonly error: ErrorInfo };

export interface ClearReleaseOptions {
  readonly journal: Journal;
  /** Where what is taken out is kept (`<config>/replaced`), so undo can bring it back. */
  readonly backupDir: string;
  /** The batch of the transfer that emptied the release: one undo reverts both. */
  readonly batchId: string;
}

/** Every file below `folder`, with its path, and every folder, deepest first. */
function flatten(folder: Folder): { files: string[]; folders: string[] } {
  const files = folder.files.map((name) => join(folder.path, name));
  const folders: string[] = [];
  for (const child of folder.folders) {
    const below = flatten(child);
    files.push(...below.files);
    folders.push(...below.folders);
  }
  folders.push(folder.path);
  return { files, folders };
}

/**
 * Clears what a download left in its release folder once its videos have gone to a library (a
 * downloads folder in `move` mode): readmes, shortcuts, the group's NFO, proof pictures, samples.
 * Nothing is deleted: each file is set aside in `backupDir` as a `removed` entry of the transfer's
 * batch, then the emptied folders are removed. A release that still holds a real video (a sample
 * does not count), a file still downloading, or something unreadable is left as it is.
 */
export async function clearRelease(
  folder: string,
  options: ClearReleaseOptions,
): Promise<ClearedRelease> {
  const tree = await readTree(folder, true).catch(() => undefined);
  if (tree === undefined) {
    return { status: 'kept', reason: 'missing' };
  }
  if (tree.opaque) {
    return { status: 'kept', reason: 'unreadable' };
  }
  const { files, folders } = flatten(tree);
  const extensionOf = (path: string): string => extname(path).slice(1).toLowerCase();
  if (files.some((path) => INCOMPLETE_EXTENSIONS.includes(extensionOf(path)))) {
    return { status: 'kept', reason: 'incomplete' };
  }
  const realVideo = (path: string): boolean =>
    VIDEO_EXTENSIONS.includes(extensionOf(path)) && !isSample(relative(folder, path));
  if (files.some(realVideo)) {
    return { status: 'kept', reason: 'videos' };
  }
  let moved = 0;
  for (const file of files) {
    try {
      await takeOut(file, options.batchId, options);
      moved++;
    } catch (error) {
      return { status: 'failed', moved, error: describeFsError(error, file).info };
    }
  }
  // `rmdir` refuses a folder that got a file meanwhile, or holds one a scan does not list (a NAS's
  // own `@eaDir`): that folder simply stays.
  for (const path of folders) {
    await rmdir(path).catch(() => undefined);
  }
  return { status: 'cleared', files: moved };
}
