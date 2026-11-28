import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from '@kinoshelf/core';
import { FakeProvider, movie } from '@kinoshelf/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, harness, makeDir, put, type Harness } from './harness.js';

afterEach(cleanup);

const DUNE = (root: string): string => join(root, 'Dune (2021)', 'Dune (2021) - 1080p.mkv');

/** A movie library and a downloads folder sending to it, in `mode`. */
async function setup(mode?: 'move' | 'copy') {
  const configDir = await makeDir();
  await put(join(configDir, 'config.yaml'), 'naming: no-id\nmetadata: none\n');
  const fake = new FakeProvider([movie(438631, 'Dune', 2021)], {}, ({ title }, candidate) =>
    title.toLowerCase().startsWith(candidate.title.toLowerCase()),
  );
  const h = await harness({
    configDir,
    config: await loadConfig(configDir),
    createProvider: () => fake,
  });
  const films = await makeDir();
  const downloads = await makeDir();
  await h.request('POST', '/api/libraries', { name: 'Films', source: films, type: 'movie' });
  const created = await h.request('POST', '/api/libraries', {
    name: 'Downloads',
    source: downloads,
    into: { movie: 'films' },
    ...(mode && { mode }),
  });
  expect(created.statusCode, created.body).toBe(201);
  await h.app.jobs.idle();
  return { h, films, downloads, replaced: join(configDir, 'replaced') };
}

async function transfer(h: Harness): Promise<void> {
  const scan = await h.request('POST', '/api/libraries/downloads/scan');
  expect(scan.statusCode).toBe(202);
  await h.app.jobs.idle();
  const run = await h.request('POST', `/api/plans/${scan.json<{ id: string }>().id}/execute`);
  expect(run.statusCode, run.body).toBe(202);
  await h.app.jobs.idle();
}

const listed = (path: string): Promise<string[]> => readdir(path).catch(() => []);

describe('cleaning a downloads folder after a move', () => {
  it('sets aside what a release left behind and removes its folder', async () => {
    const { h, films, downloads, replaced } = await setup('move');
    const release = join(downloads, 'Dune.2021.1080p.BluRay-GRP');
    await put(join(release, 'Dune.2021.1080p.BluRay-GRP.mkv'), 'dune');
    await put(join(release, 'readme.txt'), 'by GRP');
    await put(join(release, 'Sample', 'dune-sample.mkv'), 'sample');

    await transfer(h);

    expect(await readFile(DUNE(films), 'utf8')).toBe('dune');
    expect(await listed(downloads)).toEqual([]);
    // Kept aside, not deleted: the History can put them back.
    expect(await listed(replaced)).toHaveLength(2);
  });

  it('never touches the downloads folder itself, nor what lies beside a loose file', async () => {
    const { h, films, downloads } = await setup('move');
    await put(join(downloads, 'Dune.2021.1080p.mkv'), 'dune');
    await put(join(downloads, 'notes.txt'), 'mine');

    await transfer(h);

    expect(await readFile(DUNE(films), 'utf8')).toBe('dune');
    expect(await listed(downloads)).toEqual(['notes.txt']);
  });

  it('leaves a release alone when it was copied: its video is still there', async () => {
    const { h, films, downloads, replaced } = await setup('copy');
    const release = join(downloads, 'Dune.2021.1080p.BluRay-GRP');
    await put(join(release, 'Dune.2021.1080p.BluRay-GRP.mkv'), 'dune');
    await put(join(release, 'readme.txt'), 'by GRP');

    await transfer(h);

    expect(await readFile(DUNE(films), 'utf8')).toBe('dune');
    expect((await listed(release)).sort()).toEqual([
      'Dune.2021.1080p.BluRay-GRP.mkv',
      'readme.txt',
    ]);
    expect(await listed(replaced)).toEqual([]);
  });
});
