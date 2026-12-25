import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyze,
  buildProfile,
  discoverVideos,
  GuessitParser,
  type AnalyzeOptions,
  type Candidate,
  type EpisodeInfo,
  type SeasonInfo,
  type SpecialClues,
} from '../src/index.js';
import { pickSpecial } from '../src/matching/special.js';
import { FakeProvider, movie, series } from './fake-provider.js';
import { cleanup, makeDir, put } from './workspace.js';

afterEach(cleanup);

const special = (
  episode: number,
  airDate?: string,
  runtime?: number,
  title?: string,
): EpisodeInfo => ({
  season: 0,
  episode,
  ...(airDate !== undefined && { airDate }),
  ...(runtime !== undefined && { runtime }),
  ...(title !== undefined && { title }),
});
const starting = (number: number, airDate: string): SeasonInfo => ({
  season: number,
  episodes: [{ season: number, episode: 1, airDate }],
});

describe('a name that says a special and not which one', () => {
  const read = (path: string) => new GuessitParser().parse(path);

  it.each([
    [
      'Zorp.S.S02.1080p-GRP/Zorp.S.OAV.CUSTOM.MULTi.1080p.BluRay.x264-GRP.mkv',
      { title: 'Zorp S', season: 2 },
    ],
    ['Zorp (2007)/Specials/Zorp - OVA.mkv', { title: 'Zorp' }],
    ['Zorp.S02.OAD.1080p.WEB.mkv', { title: 'Zorp', season: 2 }],
    ['Black.Zorp.OAV.01.1080p.mkv', { title: 'Black Zorp', number: 1 }],
    ['Black.Zorp.OVA2.1080p.mkv', { title: 'Black Zorp', number: 2 }],
  ])('reads %s', (path, expected) => {
    expect(read(path).special).toEqual(expected);
  });

  it.each([
    'Zorp.S02E05.OAV.mkv',
    'Zorp.OAV.S00E03.mkv',
    'Terra.Nova.S01.mkv',
    'Ova.2012.mkv',
    'OAV.mkv',
  ])('leaves %s alone', (path) => {
    expect(read(path).special).toBeUndefined();
  });
});

describe('pickSpecial', () => {
  const specials = [
    special(1, '2017-03-15', 3),
    special(8, '2017-09-20', 24),
    special(22, '2021-07-09', 2),
    special(30, '2022-01-19', 24, 'Japanese Hospitality'),
  ];
  const around = { season: starting(2, '2021-07-08'), next: null };
  const pick = (
    clues: SpecialClues,
    over: object = {},
    list = specials,
    seasons: Parameters<typeof pickSpecial>[3] = around,
  ) => pickSpecial(list, clues, { title: 'Zorp', season: 2, ...over }, seasons)?.episode;

  it('takes the one whose season and length agree', () => {
    expect(pick({ minutes: 23.7 })).toBe(30);
    expect(
      pick({ minutes: 23.7 }, {}, specials, {
        season: starting(1, '2017-01-12'),
        next: starting(2, '2021-07-08'),
      }),
    ).toBe(8);
  });

  it('takes the one the file names, whatever its season', () => {
    expect(
      pick(
        { title: 'OAV 2 - Japanese Hospitality (part)' },
        { season: undefined, number: 2 },
        specials,
        { season: null, next: null },
      ),
    ).toBe(30);
  });

  it('is not sure without a season or a length, or of the second of several', () => {
    expect(pick({ minutes: 23.7 }, {}, specials, { season: null, next: null })).toBeUndefined();
    expect(pick({})).toBeUndefined();
    expect(pick({ minutes: 23.7 }, { number: 2 })).toBeUndefined();
    expect(pick({ minutes: 45 })).toBeUndefined();
  });

  it('is not sure when another could be it, one with no date or runtime included', () => {
    expect(
      pick({ minutes: 23.7 }, {}, [...specials, special(31, '2022-03-01', 25)]),
    ).toBeUndefined();
    expect(pick({ minutes: 23.7 }, {}, [...specials, special(31, '2022-03-01')])).toBeUndefined();
    expect(pick({ minutes: 23.7 }, {}, [...specials, special(31, undefined, 24)])).toBeUndefined();
  });
});

describe('analyze, with a special', () => {
  const ZORP = series(9, 'Zorp', 2017);
  const seasons = {
    '9:0': { season: 0, episodes: [special(8, '2017-09-20', 24), special(30, '2022-01-19', 24)] },
    '9:2': {
      season: 2,
      episodes: [1, 2].map((episode) => ({ season: 2, episode, airDate: '2021-07-08' })),
    },
  };
  const run = async (
    names: string[],
    over: Partial<AnalyzeOptions> = {},
    catalog: Candidate[] = [ZORP],
  ) => {
    const src = await makeDir();
    for (const name of names) {
      await put(join(src, name));
    }
    const { entries } = await analyze(await discoverVideos(src), {
      parser: new GuessitParser(),
      provider: new FakeProvider(catalog, seasons),
      profile: buildProfile({ naming: 'no-id', metadata: 'none' }),
      destinationRoot: '/lib',
      mode: 'move',
      cluesOf: () => Promise.resolve({ minutes: 23.7 }),
      ...over,
    });
    return (name: string) => entries.find(({ file }) => file.path.endsWith(name));
  };
  const OAV = 'Zorp.S02.1080p-GRP/Zorp.OAV.1080p-GRP.mkv';

  it('files it as the episode of season 0 it is, alone or with its season', async () => {
    const target = {
      classification: 'to-rename',
      parsed: { kind: 'episode', season: 0, episodes: [30] },
    };
    const alone = (await run([OAV]))('OAV.1080p-GRP.mkv');
    expect(alone).toMatchObject(target);
    expect(alone?.item?.operations[0]?.destination).toContain('s00e30');
    const entry = await run([
      OAV,
      'Zorp.S02.1080p-GRP/Zorp.S02E01.1080p-GRP.mkv',
      'Zorp.S02.1080p-GRP/Zorp.S02E02.1080p-GRP.mkv',
    ]);
    expect(entry('OAV.1080p-GRP.mkv')).toMatchObject({ ...target, cluster: 0 });
    expect(entry('S02E01.1080p-GRP.mkv')).toMatchObject({
      classification: 'to-rename',
      cluster: 0,
    });
  });

  it('leaves it as it was read when nothing is sure', async () => {
    const entry = await run([OAV], { cluesOf: () => Promise.resolve(undefined) });
    expect(entry('OAV.1080p-GRP.mkv')).toMatchObject({
      classification: 'ambiguous',
      parsed: { kind: 'unknown', episodes: [] },
    });
  });

  it('keeps a match its name settled: a special the provider lists as a movie', async () => {
    const entry = await run(['Zorp - OVA (2012).mkv'], {}, [
      movie(5, 'Zorp', 2012),
      series(9, 'Zorp', 2017),
    ]);
    expect(entry('.mkv')?.item?.externalId).toMatchObject({ id: 5 });
  });

  it('takes the episode a human chose', async () => {
    const entry = await run([OAV], {
      remembered: () => ZORP,
      rememberedEpisode: () => ({ season: 0, episode: 8 }),
    });
    expect(entry('OAV.1080p-GRP.mkv')).toMatchObject({
      classification: 'to-rename',
      parsed: { season: 0, episodes: [8] },
    });
  });
});
