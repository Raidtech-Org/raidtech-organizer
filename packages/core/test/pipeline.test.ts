import { chmod, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyze,
  discoverVideos,
  isSample,
  tooSmall,
  GuessitParser,
  KinoshelfError,
  buildProfile,
} from '../src/index.js';
import { FakeProvider, movie, season, series } from './fake-provider.js';
import { cleanup, makeDir, put } from './workspace.js';

afterEach(cleanup);

describe('cancelling', () => {
  it('stops the walk of a folder once the signal is aborted', async () => {
    const root = await makeDir();
    await put(join(root, 'Film.mp4'));
    const controller = new AbortController();
    controller.abort();
    await expect(
      discoverVideos(root, undefined, undefined, { signal: controller.signal }),
    ).rejects.toMatchObject({ info: { code: 'task.cancelled' } });
  });

  it('stops an analysis between two files', async () => {
    const root = await makeDir();
    await put(join(root, 'Dune.2021.mkv'));
    await put(join(root, 'Arrival.2016.mkv'));
    const files = await discoverVideos(root);
    const controller = new AbortController();
    await expect(
      analyze(files, {
        parser: new GuessitParser(),
        provider: new FakeProvider([], {}),
        profile: buildProfile({ naming: 'no-id', metadata: 'none' }),
        destinationRoot: await makeDir(),
        mode: 'copy',
        signal: controller.signal,
        onParsing: () => {
          controller.abort();
        },
      }),
    ).rejects.toMatchObject({ info: { code: 'task.cancelled' } });
  });
});

describe('discoverVideos', () => {
  it('finds videos recursively, skipping hidden, non-video files and symlinked folders', async () => {
    const root = await makeDir();
    const outside = await makeDir();
    await put(join(outside, 'escaped.mkv'));
    await put(join(root, 'Show', 'Season 1', 'e01.MKV'));
    await put(join(root, 'Show', 'Season 1', 'e01.srt'));
    await put(join(root, 'Film.mp4'));
    await put(join(root, '.hidden', 'x.mkv'));
    await put(join(root, '.Film.mp4.abc.kinoshelf-tmp'));
    await symlink(outside, join(root, 'link'));

    const found = await discoverVideos(root);
    expect(found.map((f) => f.displayPath)).toEqual([
      'Film.mp4',
      join('Show', 'Season 1', 'e01.MKV'),
    ]);
  });

  it('skips a link to a video given by itself, as it skips one met in a folder', async () => {
    const root = await makeDir();
    const real = await put(join(root, 'Film.mp4'));
    const link = join(root, 'Link.mp4');
    await symlink(real, link);

    expect(await discoverVideos(link)).toEqual([]);
    expect((await discoverVideos(real)).map((f) => f.displayPath)).toEqual(['Film.mp4']);
  });

  it('skips promotional samples shipped with a release', async () => {
    const root = await makeDir();
    await put(join(root, 'Film (2016)', 'Film.2016.mkv'));
    await put(join(root, 'Film (2016)', 'sample.avi'));
    await put(join(root, 'Film (2016)', 'Film.2016.1080p-sample.mkv'));
    await put(join(root, 'Film (2016)', 'Sample', 'proof.mkv'));
    await put(join(root, 'Sampler.2020.mkv'));
    const found = await discoverVideos(root);
    expect(found.map((f) => f.displayPath).sort()).toEqual([
      join('Film (2016)', 'Film.2016.mkv'),
      'Sampler.2020.mkv',
    ]);
  });

  it('skips a video far smaller than its siblings and says so', async () => {
    const root = await makeDir();
    await put(join(root, 'Film (2016)', 'Film.2016.mkv'), 'x'.repeat(10_000));
    await put(join(root, 'Film (2016)', 'Teaser.mkv'), 'x'.repeat(100));
    // A lone file and a file of another folder are never judged against it.
    await put(join(root, 'Short (2020)', 'Short.2020.mkv'), 'x'.repeat(100));
    const skipped: string[] = [];
    const found = await discoverVideos(root, undefined, undefined, {
      onSkipped: ({ displayPath, size, largest }) =>
        skipped.push(`${displayPath}:${size}/${largest}`),
    });
    expect(found.map((f) => f.displayPath).sort()).toEqual([
      join('Film (2016)', 'Film.2016.mkv'),
      join('Short (2020)', 'Short.2020.mkv'),
    ]);
    expect(skipped).toEqual([`${join('Film (2016)', 'Teaser.mkv')}:100/10000`]);
  });

  it('does not compare the loose files of a root that holds releases', async () => {
    const root = await makeDir();
    await put(join(root, 'Big.2021.mkv'), 'x'.repeat(10_000));
    await put(join(root, 'Small.2020.mkv'), 'x'.repeat(100));
    expect(await discoverVideos(root, undefined, undefined, { splitReleases: true })).toHaveLength(
      2,
    );
    expect(await discoverVideos(root)).toHaveLength(1);
  });

  it('keeps videos of similar sizes, and an empty folder of them', async () => {
    const root = await makeDir();
    await put(join(root, 'Show', 'e01.mkv'), 'x'.repeat(10_000));
    await put(join(root, 'Show', 'e02.mkv'), 'x'.repeat(600));
    await put(join(root, 'Other', 'a.mkv'), '');
    await put(join(root, 'Other', 'b.mkv'), '');
    expect(await discoverVideos(root)).toHaveLength(4);
  });

  it.each([
    [
      [10_000, 100],
      [false, true],
    ],
    [
      [10_000, 600],
      [false, false],
    ],
    [[100], [false]],
    [
      [0, 0],
      [false, false],
    ],
    [
      [10 * 1024 ** 3, 400 * 1024 ** 2],
      [false, false],
    ],
    [
      [10 * 1024 ** 3, 100 * 1024 ** 2],
      [false, true],
    ],
  ])('tooSmall(%j) is %j', (sizes, expected) => {
    expect(tooSmall(sizes)).toEqual(expected);
  });

  it('judges samples below the scanned root only', async () => {
    const root = join(await makeDir(), 'samples', 'Movies');
    await put(join(root, 'Film (2016)', 'Film.2016.mkv'));
    expect((await discoverVideos(root)).map((f) => f.displayPath)).toEqual([
      join('Film (2016)', 'Film.2016.mkv'),
    ]);
  });

  // Root ignores directory permissions: the folder would be readable.
  it.skipIf(process.getuid?.() === 0)(
    'leaves out a folder it cannot read and says so, instead of failing the scan',
    async () => {
      const root = await makeDir();
      await put(join(root, 'Film.mp4'));
      await mkdir(join(root, 'lost+found'), { mode: 0o000 });
      const unreadable: string[] = [];
      try {
        const found = await discoverVideos(root, undefined, undefined, {
          onUnreadable: (path) => unreadable.push(path),
        });
        expect(found.map((f) => f.displayPath)).toEqual(['Film.mp4']);
      } finally {
        await chmod(join(root, 'lost+found'), 0o755);
      }
      expect(unreadable).toEqual([join(root, 'lost+found')]);
    },
  );

  it.each([
    ['sample.avi', true],
    ['Film.2016-SAMPLE.mkv', true],
    ['Film [sample].mkv', true],
    ['Sample/proof.mkv', true],
    ['movie/samples/a.mkv', true],
    ['Sampler.2020.mkv', false],
    ['Resampled.mkv', false],
    ['Film.2016.mkv', false],
  ])('isSample(%j) is %s', (path, expected) => {
    expect(isSample(path)).toBe(expected);
  });

  it('keeps the scanned folder name in the path given to the parser', async () => {
    const root = join(await makeDir(), 'Breaking Bad');
    await put(join(root, 'Season 2', '02x05.mkv'));
    const [file] = await discoverVideos(root);
    expect(file?.parserPath).toBe(join('Breaking Bad', 'Season 2', '02x05.mkv'));
    expect(file?.displayPath).toBe(join('Season 2', '02x05.mkv'));
  });

  it('starts the parser’s path from a given root when one folder of it is scanned', async () => {
    const library = join(await makeDir(), 'Series');
    await put(join(library, 'Breaking Bad', 'Season 2', '02x05.mkv'));
    const [file] = await discoverVideos(
      join(library, 'Breaking Bad', 'Season 2'),
      undefined,
      undefined,
      {
        parserRoot: library,
      },
    );
    expect(file?.parserPath).toBe(join('Series', 'Breaking Bad', 'Season 2', '02x05.mkv'));
    expect(file?.release).toBe(join(library, 'Breaking Bad', 'Season 2'));
  });

  it('accepts a single file', async () => {
    const dir = join(await makeDir(), 'Movies');
    const path = await put(join(dir, 'Dune.2021.mkv'));
    expect(await discoverVideos(path)).toEqual([
      {
        path,
        displayPath: 'Dune.2021.mkv',
        parserPath: join('Movies', 'Dune.2021.mkv'),
        release: path,
      },
    ]);
  });

  it('ignores a single file that is not a video', async () => {
    expect(await discoverVideos(await put(join(await makeDir(), 'a.txt')))).toEqual([]);
  });

  it('tells how many videos it found as it walks, and counts nothing else', async () => {
    const root = await makeDir();
    await put(join(root, 'A.2020.mkv'));
    await put(join(root, 'notes.txt'));
    await put(join(root, 'sub', 'B.2021.mp4'));
    const seen: number[] = [];
    const found = await discoverVideos(root, undefined, (count) => seen.push(count));
    expect(seen).toEqual([1, 2]);
    expect(found).toHaveLength(2);
  });

  it('reports a path that does not exist', async () => {
    await expect(discoverVideos('/nonexistent/kinoshelf')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof KinoshelfError && error.info.code === 'discover.not-found',
    );
  });
});

describe('releases', () => {
  const analyzeSource = async (src: string, provider: FakeProvider) =>
    analyze(await discoverVideos(src, undefined, undefined, { splitReleases: true }), {
      parser: new GuessitParser(),
      provider,
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: await makeDir(),
      mode: 'copy',
    });

  it('tells the release of a file: the folder under the root, the root, or the file', async () => {
    const root = await makeDir();
    await put(join(root, 'Show.S01', 'Season 1', 'e01.mkv'));
    await put(join(root, 'Show.S01', 'e02.mkv'));
    await put(join(root, 'Film.2020.mkv'));
    const split = await discoverVideos(root, undefined, undefined, { splitReleases: true });
    expect(split.map((f) => f.release)).toEqual([
      join(root, 'Film.2020.mkv'),
      join(root, 'Show.S01'),
      join(root, 'Show.S01'),
    ]);
    const whole = await discoverVideos(root);
    expect(new Set(whole.map((f) => f.release))).toEqual(new Set([root]));
  });

  it('matches the episodes of a folder together, and the ones of another show among themselves', async () => {
    const src = await makeDir();
    await put(join(src, 'Pack', 'Odd.Show.S01E01.mkv'));
    await put(join(src, 'Pack', 'Odd.Show.S01E02.mkv'));
    await put(join(src, 'Pack', 'Odd.Show.S01E03.mkv'));
    await put(join(src, 'Pack', 'Other.Thing.S01E01.mkv'));
    await put(join(src, 'Pack', 'Other.Thing.S01E02.mkv'));
    const provider = new FakeProvider(
      [series(1, 'Odd Show', 2010), series(2, 'Other Thing', 2012)],
      { '1:1': season(1, [1, 2, 3]), '2:1': season(1, [1, 2]) },
      (query, candidate) => query.title.split(' ')[0] === candidate.title.split(' ')[0],
    );

    const result = await analyzeSource(src, provider);

    expect(provider.calls.filter((c) => c.method === 'searchSeries')).toHaveLength(2);
    const byName = (name: string) => result.entries.find((e) => e.file.displayPath.includes(name));
    expect(byName('Odd.Show.S01E02')).toMatchObject({
      cluster: 0,
      classification: 'to-rename',
    });
    // The two episodes of the other show are one group: one search for both.
    expect(byName('Other.Thing.S01E01')).toMatchObject({ cluster: 1, classification: 'to-rename' });
    expect(byName('Other.Thing.S01E02')).toMatchObject({ cluster: 1, classification: 'to-rename' });
    expect(new Set(result.entries.map((e) => e.file.release)).size).toBe(1);
  });

  it('does not group movies: each is its own', async () => {
    const src = await makeDir();
    await put(join(src, 'Box', 'Dune.2021.mkv'));
    await put(join(src, 'Box', 'Casablanca.1942.mkv'));
    const result = await analyzeSource(
      src,
      new FakeProvider([movie(1, 'Dune', 2021), movie(2, 'Casablanca', 1942)], {}, (q, c) =>
        q.title.startsWith(c.title.slice(0, 4)),
      ),
    );
    expect(result.entries.map((e) => [e.cluster, e.classification])).toEqual([
      [0, 'to-rename'],
      [0, 'to-rename'],
    ]);
  });
});

describe('analyze', () => {
  it('classifies a whole folder, end to end', async () => {
    const src = await makeDir();
    const lib = await makeDir();
    await put(join(src, 'Dune.2021.UHD.BluRay.x265-GRP.mkv'));
    await put(join(src, 'Breaking.Bad.S02E05.720p.mkv'));
    await put(join(src, 'Casablanca.1942.mkv'));
    await put(join(src, 'zzqx.2020.mkv'));
    // Already in place in the library.
    await put(join(lib, 'Casablanca (1942) {tmdb-289}', 'Casablanca (1942) {tmdb-289}.mkv'));

    const provider = new FakeProvider(
      [
        movie(438631, 'Dune', 2021),
        movie(841, 'Dune', 1984),
        movie(289, 'Casablanca', 1942),
        series(1396, 'Breaking Bad', 2008),
      ],
      { '1396:2': season(2, [1, 2, 3, 4, 5, 6]) },
      (query, candidate) =>
        query.title.toLowerCase().includes(candidate.title.toLowerCase().slice(0, 4)),
    );

    const progress: number[] = [];
    const result = await analyze(await discoverVideos(src), {
      parser: new GuessitParser(),
      provider,
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: lib,
      mode: 'copy',
      onProgress: (done) => progress.push(done),
    });

    const entry = (name: string) => result.entries.find((e) => e.file.displayPath.startsWith(name));
    expect(entry('Dune')?.classification).toBe('to-rename');
    expect(entry('Dune')?.item?.operations[0]).toMatchObject({
      destination: join(lib, 'Dune (2021) {tmdb-438631}', 'Dune (2021) {tmdb-438631}.mkv'),
    });
    expect(entry('Breaking')?.classification).toBe('to-rename');
    expect(entry('Casablanca')?.classification).toBe('conflict'); // its destination is taken
    expect(entry('zzqx')?.classification).toBe('unrecognized');
    expect(result.plan.items).toHaveLength(3);
    expect(progress).toHaveLength(4);
    expect(progress.at(-1)).toBe(4);
  });

  it('names a work chosen by hand for the files of its kind, whatever they say', async () => {
    const lib = await makeDir();
    const wrong = await put(
      join(lib, 'Three Body {tmdb-1}', 'Three Body (2020) - s01e01 {tmdb-1}.mkv'),
    );
    const film = await put(join(lib, 'Dune (2021)', 'Dune.2021.mkv'));
    const provider = new FakeProvider(
      [series(1, 'Three Body', 2020), series(2, '3 Body Problem', 2024), movie(5, 'Dune', 2021)],
      { '2:1': season(1, [1]) },
    );
    const result = await analyze(await discoverVideos(lib), {
      parser: new GuessitParser(),
      provider,
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: lib,
      mode: 'move',
      forced: series(2, '3 Body Problem', 2024),
    });
    const byPath = new Map(result.entries.map((e) => [e.file.path, e]));
    expect(byPath.get(wrong)?.classification).toBe('to-rename');
    expect(byPath.get(wrong)?.item?.operations[0]?.destination).toContain(
      join(lib, '3 Body Problem (2024) {tmdb-2}', 'Season 01'),
    );
    // A movie is not a series: it is matched as it would have been.
    expect(byPath.get(film)?.item?.externalId).toMatchObject({ id: 5 });
  });

  it('reports a file already in the library as compliant', async () => {
    const lib = await makeDir();
    const path = await put(join(lib, 'Dune (2021) {tmdb-438631}', 'Dune (2021) {tmdb-438631}.mkv'));
    const result = await analyze(await discoverVideos(lib), {
      parser: new GuessitParser(),
      provider: new FakeProvider([movie(438631, 'Dune', 2021)]),
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: lib,
      mode: 'move',
    });
    expect(result.entries.map((e) => [e.file.path, e.classification])).toEqual([
      [path, 'compliant'],
    ]);
  });

  it('flags two same-titled movies without a year as ambiguous', async () => {
    const src = await makeDir();
    await put(join(src, 'Dune.1080p.mkv'));
    const result = await analyze(await discoverVideos(src), {
      parser: new GuessitParser(),
      provider: new FakeProvider([movie(1, 'Dune', 2021), movie(2, 'Dune', 1984)]),
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: await makeDir(),
      mode: 'copy',
    });
    expect(result.entries[0]?.classification).toBe('ambiguous');
    expect(result.plan.items).toEqual([]);
  });

  it('takes the work validated earlier for a path, and weighs the name of the others', async () => {
    const src = await makeDir();
    const chosen = await put(join(src, 'Dune.1080p.mkv'));
    await put(join(src, 'Dune.2160p.mkv'));
    const lynch = movie(2, 'Dune', 1984);
    const result = await analyze(await discoverVideos(src), {
      parser: new GuessitParser(),
      provider: new FakeProvider([movie(1, 'Dune', 2021), lynch]),
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: await makeDir(),
      mode: 'copy',
      remembered: (path) => (path === chosen ? lynch : undefined),
    });
    const byPath = new Map(result.entries.map((e) => [e.file.path, e]));
    expect(byPath.get(chosen)?.classification).toBe('to-rename');
    expect(byPath.get(chosen)?.item?.externalId).toMatchObject({ id: 2 });
    expect(byPath.get(join(src, 'Dune.2160p.mkv'))?.classification).toBe('ambiguous');
  });

  it('keeps the work validated for an episode TMDB lacks, inside a release matched as a whole', async () => {
    const src = await makeDir();
    for (const episode of ['01', '02', '07']) {
      await put(join(src, 'Zorp (2010)', 'Season 01', `Zorp.S01E${episode}.mkv`));
    }
    const late = join(src, 'Zorp (2010)', 'Season 01', 'Zorp.S01E07.mkv');
    const zorp = series(77, 'Zorp', 2010);
    const run = async (remembered?: (path: string) => typeof zorp | undefined) =>
      new Map(
        (
          await analyze(await discoverVideos(src, undefined, undefined, { splitReleases: true }), {
            parser: new GuessitParser(),
            provider: new FakeProvider([zorp], { '77:1': season(1, [1, 2]) }),
            profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
            destinationRoot: await makeDir(),
            mode: 'copy',
            ...(remembered && { remembered }),
          })
        ).entries.map((e) => [e.file.path, e.classification]),
      );

    // TMDB has no episode 7: the name alone leaves it to a human.
    expect((await run()).get(late)).toBe('ambiguous');
    const kept = await run((path) => (path === late ? zorp : undefined));
    expect([...kept.values()]).toEqual(['to-rename', 'to-rename', 'to-rename']);
  });

  it('lets a work forced by hand win over the one remembered', async () => {
    const src = await makeDir();
    const path = await put(join(src, 'Dune.1080p.mkv'));
    const villeneuve = movie(1, 'Dune', 2021);
    const result = await analyze(await discoverVideos(src), {
      parser: new GuessitParser(),
      provider: new FakeProvider([villeneuve, movie(2, 'Dune', 1984)]),
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: await makeDir(),
      mode: 'copy',
      forced: villeneuve,
      remembered: () => movie(2, 'Dune', 1984),
    });
    expect(result.entries.map((e) => [e.file.path, e.item?.externalId.id])).toEqual([[path, 1]]);
  });

  it('keeps results in file order whatever the concurrency', async () => {
    const src = await makeDir();
    for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) {
      await put(join(src, `${n}.mkv`));
    }
    const result = await analyze(await discoverVideos(src), {
      parser: new GuessitParser(),
      provider: new FakeProvider([]),
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: await makeDir(),
      mode: 'copy',
      concurrency: 3,
    });
    expect(result.entries.map((e) => e.file.displayPath)).toEqual([
      'a.mkv',
      'b.mkv',
      'c.mkv',
      'd.mkv',
      'e.mkv',
      'f.mkv',
    ]);
  });

  it('plans from the absolute path even though the parser saw a relative one', async () => {
    const root = await makeDir();
    const path = await put(join(root, 'Movies', 'Dune.2021.mkv'));
    await mkdir(join(root, 'lib'));
    const result = await analyze(await discoverVideos(join(root, 'Movies')), {
      parser: new GuessitParser(),
      provider: new FakeProvider([movie(438631, 'Dune', 2021)]),
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: join(root, 'lib'),
      mode: 'copy',
    });
    expect(result.entries[0]?.parsed.path).toBe(path);
    expect(result.plan.items[0]?.operations[0]).toMatchObject({ source: path });
  });

  it('lets the event loop run while it parses, so a server stays reachable', async () => {
    const root = await makeDir();
    for (const name of ['A.2020.mkv', 'B.2021.mkv', 'C.2022.mkv']) {
      await put(join(root, 'Movies', name));
    }
    const files = await discoverVideos(join(root, 'Movies'));
    const inner = new GuessitParser();
    let ran = false;
    let ranBeforeLastFile = false;
    let parsed = 0;
    // Each parse takes longer than a slice, as thousands of files do together.
    const slow = {
      parse: (path: string) => {
        const until = performance.now() + 30;
        while (performance.now() < until) {
          // busy-wait: the parser is synchronous
        }
        if (++parsed === 1) {
          setImmediate(() => (ran = true));
        }
        if (parsed === files.length) {
          ranBeforeLastFile = ran;
        }
        return inner.parse(path);
      },
    };
    await analyze(files, {
      parser: slow,
      provider: new FakeProvider([]),
      profile: buildProfile({ naming: 'with-id', metadata: 'none' }),
      destinationRoot: join(root, 'lib'),
      mode: 'copy',
    });
    expect(ranBeforeLastFile).toBe(true);
  });
});
