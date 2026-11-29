import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, harness, jobEntries, makeDir, put, type Harness } from './harness.js';

afterEach(cleanup);

interface EntryBody {
  id: string;
  path: string;
  classification: string;
}

/** A folder of files the fake provider does not know, sent as one job. */
async function setup(names: readonly string[]) {
  const h = await harness();
  const source = await makeDir();
  for (const name of names) {
    await put(join(source, name));
  }
  const scan = async (): Promise<EntryBody[]> => {
    const jobId = (await h.request('POST', '/api/jobs', { path: source })).json<{ id: string }>()
      .id;
    await h.app.jobs.idle();
    return jobEntries<EntryBody>(h, jobId);
  };
  return { h, source, scan };
}

const listed = async (h: Harness): Promise<string[]> =>
  (await h.request('GET', '/api/ignored-files'))
    .json<{ items: { path: string }[] }>()
    .items.map(({ path }) => path);

describe('Ignore', () => {
  it('leaves the file out of the next scans, until it is shown again', async () => {
    const { h, scan } = await setup(['Special.Bonus.mkv', 'Other.Bonus.mkv']);
    const first = await scan();
    const special = first.find(({ path }) => path.endsWith('Special.Bonus.mkv'));
    expect(special?.classification).toBe('unrecognized');

    expect((await h.request('POST', `/api/entries/${special?.id ?? ''}/ignore`)).statusCode).toBe(
      200,
    );
    expect(await listed(h)).toEqual([special?.path]);

    // Nothing else is left out, and the file is still on the disk to be shown again.
    expect((await scan()).map(({ path }) => path)).toEqual([
      first.find(({ path }) => path.endsWith('Other.Bonus.mkv'))?.path,
    ]);

    const restored = await h.request('POST', '/api/ignored-files/restore', {
      paths: [special?.path],
    });
    expect(restored.json()).toEqual({ restored: 1 });
    expect(await listed(h)).toEqual([]);
    expect(await scan()).toHaveLength(2);
  });

  it('takes the episodes of the release that wait for a person with it', async () => {
    const { h, scan } = await setup(['Pack/Zorp.S01E01.mkv', 'Pack/Zorp.S01E02.mkv']);
    const [first] = await scan();

    await h.request('POST', `/api/entries/${first?.id ?? ''}/ignore`);

    expect(await listed(h)).toHaveLength(2);
    expect(await scan()).toEqual([]);
  });

  it('remembers the files set aside many at once', async () => {
    const { h, scan } = await setup(['A.Bonus.mkv', 'B.Bonus.mkv']);
    const ids = (await scan()).map(({ id }) => id);

    const answer = await h.request('POST', '/api/entries/ignore', { ids });

    expect(answer.json()).toEqual({ ignored: 2, held: 0 });
    expect(await listed(h)).toHaveLength(2);
    expect(await scan()).toEqual([]);
  });
});
