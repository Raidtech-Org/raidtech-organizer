import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearRelease, MemoryJournal, undoBatch } from '../src/index.js';
import { cleanup, makeDir, put } from './workspace.js';

afterEach(cleanup);

const exists = async (path: string): Promise<boolean> =>
  readdir(path).then(
    () => true,
    () => false,
  );

async function release(files: Record<string, string>) {
  const downloads = await makeDir();
  const folder = join(downloads, 'Dune.2021.1080p.BluRay-GRP');
  for (const [name, content] of Object.entries(files)) {
    await put(join(folder, name), content);
  }
  return { downloads, folder, journal: new MemoryJournal(), backupDir: await makeDir() };
}

describe('clearRelease', () => {
  it('sets aside what a release left once its videos are gone, and removes the folder', async () => {
    const { downloads, folder, journal, backupDir } = await release({
      'readme.txt': 'by GRP',
      'Dune.url': '[InternetShortcut]',
      'GRP.nfo': 'release notes',
      'Sample/dune-sample.mkv': 'sample',
      'Proof/cover.jpg': 'jpg',
    });
    await mkdir(join(folder, 'Empty'));

    const cleared = await clearRelease(folder, { journal, backupDir, batchId: 'b1' });

    expect(cleared).toEqual({ status: 'cleared', files: 5 });
    expect(await readdir(downloads)).toEqual([]);
    // Nothing is deleted: every file is kept aside and journaled in the batch.
    expect(await readdir(backupDir)).toHaveLength(5);
    expect(journal.entriesOf('b1').map((entry) => entry.kind)).toEqual(Array(5).fill('removed'));
  });

  it('puts everything back, folders included, when the batch is undone', async () => {
    const { folder, journal, backupDir } = await release({
      'readme.txt': 'by GRP',
      'Sample/dune-sample.mkv': 'sample',
    });
    await clearRelease(folder, { journal, backupDir, batchId: 'b1' });

    const undone = await undoBatch(journal, 'b1');

    expect(undone?.entries.map((entry) => entry.status)).toEqual(['undone', 'undone']);
    expect(await readFile(join(folder, 'readme.txt'), 'utf8')).toBe('by GRP');
    expect(await readFile(join(folder, 'Sample', 'dune-sample.mkv'), 'utf8')).toBe('sample');
  });

  it('keeps a release that still holds a video: one left to validate, or a copy', async () => {
    const { folder, journal, backupDir } = await release({
      'Dune.2021.1080p.BluRay-GRP.mkv': 'video',
      'readme.txt': 'by GRP',
    });

    expect(await clearRelease(folder, { journal, backupDir, batchId: 'b1' })).toEqual({
      status: 'kept',
      reason: 'videos',
    });
    expect((await readdir(folder)).sort()).toEqual([
      'Dune.2021.1080p.BluRay-GRP.mkv',
      'readme.txt',
    ]);
    expect(journal.entriesOf('b1')).toEqual([]);
  });

  it('keeps a release still downloading', async () => {
    const { folder, journal, backupDir } = await release({
      'Dune.2021.1080p.BluRay-GRP.mkv.part': 'half',
      'readme.txt': 'by GRP',
    });

    expect(await clearRelease(folder, { journal, backupDir, batchId: 'b1' })).toEqual({
      status: 'kept',
      reason: 'incomplete',
    });
    expect(await exists(folder)).toBe(true);
  });

  it('has nothing to do for a folder that is already gone', async () => {
    const journal = new MemoryJournal();
    const gone = join(await makeDir(), 'Gone');
    expect(
      await clearRelease(gone, { journal, backupDir: await makeDir(), batchId: 'b1' }),
    ).toEqual({ status: 'kept', reason: 'missing' });
  });
});
