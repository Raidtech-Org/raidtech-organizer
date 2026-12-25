import { join } from 'node:path';
import { series } from '@kinoshelf/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { ManualMatches } from '../src/manual-matches.js';
import { cluesFromFormat } from '../src/probe.js';
import { cleanup, fakeProvider, harness, jobEntries, makeDir, put } from './harness.js';

afterEach(cleanup);

const ZORP = { kind: 'series', id: { provider: 'tmdb', id: 77 }, title: 'Zorp', year: 2010 };

interface EntryBody {
  id: string;
  path: string;
  classification: string;
  destination: string | null;
  parsed: { kind: string; season?: number; episodes: number[] };
}

/** A show with two specials of the same length, which nothing in the file tells apart. */
async function setup() {
  const provider = {
    ...fakeProvider,
    searchSeries: () => Promise.resolve([series(77, 'Zorp', 2010)]),
    getSeriesDetails: async () => {
      const details = await fakeProvider.getSeriesDetails({ provider: 'tmdb', id: 77 });
      return {
        ...(details ?? {
          kind: 'series' as const,
          id: { provider: 'tmdb', id: 77 },
          title: 'Zorp',
          originalTitle: 'Zorp',
          genres: [],
          tags: [],
          studios: [],
          countries: [],
          cast: [],
        }),
        seasons: [{ season: 0 }, { season: 1 }],
      };
    },
    getSeason: (_id: unknown, season: number) =>
      Promise.resolve(
        season > 1
          ? null
          : {
              season,
              episodes: [1, 2].map((episode) => ({
                season,
                episode,
                title: `Part ${String(episode)}`,
                runtime: 24,
              })),
            },
      ),
  };
  const h = await harness({
    createProvider: () => provider,
    clueReader: () => Promise.resolve({ minutes: 24 }),
  });
  const source = await makeDir();
  const path = await put(join(source, 'Zorp.OAV.1080p.mkv'));
  const analyse = async (): Promise<EntryBody> => {
    const { id } = (await h.request('POST', '/api/jobs', { path: source })).json<{ id: string }>();
    await h.app.jobs.idle();
    const [entry] = jobEntries<EntryBody>(h, id);
    if (!entry) {
      throw new Error('no entry');
    }
    return entry;
  };
  return { h, path, analyse };
}

describe('picking the episode of a file by hand', () => {
  it('lists the episodes of a series, the specials last', async () => {
    const { h } = await setup();
    const answer = await h.request('GET', '/api/search/series/77/episodes');
    expect(answer.statusCode).toBe(200);
    const seasons = answer.json<{ season: number; episodes: object[] }[]>();
    expect(seasons.map(({ season }) => season)).toEqual([1, 0]);
    expect(seasons[1]?.episodes[1]).toEqual({ episode: 2, title: 'Part 2', runtime: 24 });
  });

  it('has no name for the file without one, and files it as the one picked', async () => {
    const { h, path, analyse } = await setup();
    const entry = await analyse();
    expect(entry).toMatchObject({ classification: 'ambiguous', parsed: { kind: 'unknown' } });

    const preview = (body: object) => h.request('POST', `/api/entries/${entry.id}/preview`, body);
    expect((await preview(ZORP)).json<{ conflicts: object[] }>().conflicts).toHaveLength(1);
    const episode = { season: 0, episode: 2 };
    const shown = (await preview({ ...ZORP, episode })).json<EntryBody>();
    expect(shown).toMatchObject({ conflicts: [] });
    expect(shown.destination).toContain('s00e02');

    const matched = (await h.match(entry.id, { ...ZORP, episode })).json<EntryBody>();
    expect(matched).toMatchObject({
      classification: 'to-rename',
      destination: shown.destination,
      parsed: { kind: 'episode', season: 0, episodes: [2] },
    });

    // The next analysis takes the choice, series and episode, without asking again.
    expect(await analyse()).toMatchObject({
      classification: 'to-rename',
      parsed: { season: 0, episodes: [2] },
    });
    const manual = new ManualMatches(h.database);
    expect(manual.recallEpisode(path)).toEqual(episode);
    expect(manual.recall(path)).not.toHaveProperty('picked');
  });

  it('refuses an episode that is no number', async () => {
    const { h, analyse } = await setup();
    const { id } = await analyse();
    const answer = await h.request('POST', `/api/entries/${id}/match`, {
      ...ZORP,
      episode: { season: 0 },
    });
    expect(answer.statusCode).toBe(400);
  });
});

describe('cluesFromFormat', () => {
  it('reads the title and the length, and nothing from a file that says neither', () => {
    expect(
      cluesFromFormat('{"format":{"duration":"1420.109000","tags":{"title":"OAV. The Inn"}}}'),
    ).toEqual({ title: 'OAV. The Inn', minutes: 1420.109 / 60 });
    expect(cluesFromFormat('{"format":{"duration":"N/A","tags":{"title":" "}}}')).toEqual({});
    expect(cluesFromFormat('{}')).toEqual({});
  });
});
