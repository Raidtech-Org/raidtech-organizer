import { join } from 'node:path';
import { loadConfig } from '@kinoshelf/core';
import { FakeProvider, movie, season, series } from '@kinoshelf/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, harness, jobEntries, makeDir, put, type Harness } from './harness.js';

afterEach(cleanup);

/** Spirited Away (Japanese animation), Toy Story (American animation), Frieren (tagged anime). */
function provider(): FakeProvider {
  const fake = new FakeProvider(
    [
      movie(129, 'Spirited Away', 2001),
      movie(862, 'Toy Story', 1995),
      series(209867, 'Frieren', 2023),
    ],
    { '209867:1': season(1, [1, 2]) },
    ({ title }, candidate) => title.toLowerCase().startsWith(candidate.title.toLowerCase()),
  );
  fake.traits.set(129, { genreIds: [16, 10751], originalLanguage: 'ja' });
  fake.traits.set(862, { genreIds: [16], originalLanguage: 'en' });
  fake.traits.set(209867, { genreIds: [10759], originalLanguage: 'ja', tags: ['anime'] });
  return fake;
}

interface Arrival {
  id: string;
  file: string;
  destination: { libraryId: string | null };
  destinationOptions: { id: string }[];
}

interface EntryBody {
  path: string;
  destination: string | null;
}

/** Films, Series and Animes (one folder for anime movies and shows), and a downloads folder. */
async function setup(into: Record<string, string>) {
  const configDir = await makeDir();
  await put(join(configDir, 'config.yaml'), 'naming: no-id\nmetadata: none\n');
  const fake = provider();
  const h = await harness({
    configDir,
    config: await loadConfig(configDir),
    createProvider: () => fake,
  });
  const roots = { films: await makeDir(), series: await makeDir(), animes: await makeDir() };
  const create = (body: object) => h.request('POST', '/api/libraries', body);
  await create({ name: 'Films', source: roots.films, type: 'movie' });
  await create({ name: 'Series', source: roots.series, type: 'series' });
  await create({ name: 'Animes', source: roots.animes, type: 'series' });
  const downloads = await makeDir();
  const created = await create({ name: 'Downloads', source: downloads, into });
  expect(created.statusCode, created.body).toBe(201);
  await h.app.jobs.idle();
  return { h, roots, downloads };
}

async function scan(h: Harness): Promise<string> {
  const response = await h.request('POST', '/api/libraries/downloads/scan');
  expect(response.statusCode).toBe(202);
  await h.app.jobs.idle();
  return response.json<{ id: string }>().id;
}

const arrivals = async (h: Harness): Promise<Arrival[]> =>
  (await h.request('GET', '/api/arrivals')).json<{ items: Arrival[] }>().items;

const libraryOf = (found: Arrival[], file: string): string | null | undefined =>
  found.find((arrival) => arrival.file === file)?.destination.libraryId;

describe('anime arrivals', () => {
  const INTO = { movie: 'films', series: 'series', anime: 'animes' };

  it('sends anime movies and shows to the anime library, side by side, and the rest as before', async () => {
    const { h, roots, downloads } = await setup(INTO);
    await put(join(downloads, 'Spirited.Away.2001.1080p.mkv'));
    await put(join(downloads, 'Toy.Story.1995.1080p.mkv'));
    await put(join(downloads, 'Frieren.S01', 'Frieren.S01E01.1080p.mkv'));
    await put(join(downloads, 'Frieren.S01', 'Frieren.S01E02.1080p.mkv'));
    const jobId = await scan(h);

    const found = await arrivals(h);
    expect(libraryOf(found, 'Spirited.Away.2001.1080p.mkv')).toBe('animes');
    expect(libraryOf(found, 'Frieren.S01E01.1080p.mkv')).toBe('animes');
    expect(libraryOf(found, 'Frieren.S01E02.1080p.mkv')).toBe('animes');
    expect(libraryOf(found, 'Toy.Story.1995.1080p.mkv')).toBe('films');

    // Planned in the anime library, each in the layout of its kind.
    const planned = new Map(
      jobEntries<EntryBody>(h, jobId).map((entry) => [entry.path, entry.destination]),
    );
    expect(planned.get(join(downloads, 'Spirited.Away.2001.1080p.mkv'))).toBe(
      join(roots.animes, 'Spirited Away (2001)', 'Spirited Away (2001) - 1080p.mkv'),
    );
    expect(planned.get(join(downloads, 'Frieren.S01', 'Frieren.S01E01.1080p.mkv'))).toBe(
      join(roots.animes, 'Frieren (2023)', 'Season 01', 'Frieren (2023) - s01e01 - 1080p.mkv'),
    );
    expect(planned.get(join(downloads, 'Toy.Story.1995.1080p.mkv'))).toBe(
      join(roots.films, 'Toy Story (1995)', 'Toy Story (1995) - 1080p.mkv'),
    );
  });

  it('offers the anime library for both kinds of work', async () => {
    const { h, downloads } = await setup(INTO);
    await put(join(downloads, 'Toy.Story.1995.1080p.mkv'));
    await scan(h);

    const [toy] = await arrivals(h);
    expect(toy?.destinationOptions.map((option) => option.id)).toEqual(['films', 'animes']);
  });

  it('sends a work chosen by hand to the anime library when it is one', async () => {
    const { h, roots, downloads } = await setup(INTO);
    await put(join(downloads, 'Mystery.Home.Video.mkv'));
    await scan(h);
    const [mystery] = await arrivals(h);

    const matched = await h.match(mystery?.id ?? '', {
      kind: 'movie',
      id: { provider: 'tmdb', id: 129 },
      title: 'Spirited Away',
      year: 2001,
    });
    expect(matched.statusCode, JSON.stringify(matched.json())).toBe(200);
    expect(matched.json()).toMatchObject({
      destination: join(roots.animes, 'Spirited Away (2001)', 'Spirited Away (2001).mkv'),
    });
  });

  it('keeps sending anime to films and series when the folder names no anime library', async () => {
    const { h, downloads } = await setup({ movie: 'films', series: 'series' });
    await put(join(downloads, 'Spirited.Away.2001.1080p.mkv'));
    await scan(h);

    expect(libraryOf(await arrivals(h), 'Spirited.Away.2001.1080p.mkv')).toBe('films');
  });

  it('lists the movies a series library holds apart, which its tree of shows leaves out', async () => {
    const { h, downloads } = await setup(INTO);
    await put(join(downloads, 'Spirited.Away.2001.1080p.mkv'));
    await put(join(downloads, 'Frieren.S01', 'Frieren.S01E01.1080p.mkv'));
    const jobId = await scan(h);
    expect((await h.request('POST', `/api/plans/${jobId}/execute`)).statusCode).toBe(202);
    await h.app.jobs.idle();

    interface Page {
      library: { movies: number };
      counts: { all: number };
      total: number;
      items: { title: string | null }[];
    }
    const read = async (query: string): Promise<Page> =>
      (await h.request('GET', `/api/libraries/animes/items?${query}`)).json<Page>();

    // The page of the tree says how many movies the library holds, so the web can offer them.
    expect((await read('limit=1')).library.movies).toBe(1);
    const movies = await read('kind=movie&limit=50');
    expect(movies.items.map((item) => item.title)).toEqual(['Spirited Away']);
    expect(movies.total).toBe(1);
    expect(movies.counts.all).toBe(1);
    // A movie library has nothing of the kind to offer apart.
    const films = (await h.request('GET', '/api/libraries/films/items?limit=1')).json<Page>();
    expect(films.library.movies).toBe(0);
  });

  it('refuses an anime destination that is not a library, and to delete the one in use', async () => {
    const { h } = await setup(INTO);
    const other = await makeDir();
    const refused = await h.request('POST', '/api/libraries', {
      name: 'Elsewhere',
      source: other,
      into: { anime: 'ghost' },
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: { code: 'library.invalid' } });

    const removed = await h.request('DELETE', '/api/libraries/animes');
    expect(removed.statusCode).toBe(409);
    expect(removed.json()).toEqual({
      error: { code: 'library.in-use', params: { name: 'Downloads' } },
    });
  });
});
