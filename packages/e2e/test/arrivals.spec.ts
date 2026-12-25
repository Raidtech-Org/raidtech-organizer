import { access, mkdir, readdir, writeFile } from 'node:fs/promises';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { AUTH_HEADERS, incoming, library } from '../support.js';
import { scanLibrary, signIn, signInAt } from './helpers.js';

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );
const DUNE = library('films', 'Dune (2021) {tmdb-438631}', 'Dune (2021) {tmdb-438631} - 1080p.mkv');

test('validates an arrival and finds it in the library it was sent to', async ({
  page,
  request,
}) => {
  const folder = incoming('arrivals-dune');
  await mkdir(folder, { recursive: true });
  // No year: Dune of 1984 and Dune of 2021 both fit, so a human has to choose.
  await writeFile(`${folder}/Dune.1080p.mkv`, 'video');
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: { name: 'Dune drop', source: folder, into: { movie: 'films', series: 'series' } },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await scanLibrary(request, id);

  await signIn(page);
  await page.goto('/arrivals');
  await page.getByRole('button', { name: /Dune\.1080p\.mkv/ }).click();

  // The 2021 film, sent to the library the folder points at.
  await expect(page.getByRole('radio', { name: /Dune \(2021\)/ })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Destination library' })).toHaveValue('films');
  await expect(page.getByText(DUNE)).toBeVisible();
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Transfer started' })).toBeVisible();
  await expect.poll(() => exists(DUNE)).toBe(true);

  // The library lists it once transferred, without a new scan.
  await page.getByRole('link', { name: 'Films' }).first().click();
  await expect(page.getByRole('button', { name: /Dune/ })).toBeVisible();
});

test('transfers a file Kinoshelf matched but the scan only read, as planned', async ({
  page,
  request,
}) => {
  // Its own name and picture size: other tests leave an Alien of their own waiting in Arrivals.
  const folder = incoming('arrivals-ready');
  const release = 'Alien.1979.2160p-READY';
  const alien = library('films', 'Alien (1979) {tmdb-348}', 'Alien (1979) {tmdb-348} - 2160p.mkv');
  await mkdir(`${folder}/${release}`, { recursive: true });
  await writeFile(`${folder}/${release}/${release}.mkv`, 'video');
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: { name: 'Ready drop', source: folder, into: { movie: 'films', series: 'series' } },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await scanLibrary(request, id);

  await signIn(page);
  await page.goto('/arrivals?state=ready');
  const row = page.getByRole('button', { name: new RegExp(release.replaceAll('.', '\\.')) });
  await expect(row).toContainText('Ready to transfer');

  // Nothing to choose: the match is kept, and "Transfer" runs the plan as it is.
  await row.click();
  await expect(page.getByText(alien)).toBeVisible();
  await page.getByRole('button', { name: 'Transfer', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Transfer started' })).toBeVisible();
  await expect.poll(() => exists(alien)).toBe(true);
  await expect(row).toHaveCount(0);
});

/**
 * The arrival folders the tests above left behind: "Check now" reads every one of them, watched or
 * not, so a test about what it finds needs the stack without them. Each test makes its own.
 */
async function removeArrivalFolders(request: APIRequestContext): Promise<void> {
  const libraries = (await (
    await request.get('/api/libraries', { headers: AUTH_HEADERS })
  ).json()) as { id: string; into?: unknown }[];
  for (const { id } of libraries.filter((library) => library.into)) {
    await request.delete(`/api/libraries/${id}`, { headers: AUTH_HEADERS });
  }
}

test('has no Arrivals tab while there is no arrival folder', async ({ page, request }) => {
  await removeArrivalFolders(request);
  await signIn(page);
  await page.goto('/libraries');
  await expect(page.getByRole('link', { name: 'Films' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Arrivals/ })).toHaveCount(0);
});

test('Check now submits what a watched folder holds without waiting for it to settle', async ({
  page,
  request,
}) => {
  await removeArrivalFolders(request);
  const folder = incoming('arrivals-watched');
  await mkdir(folder, { recursive: true });
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: {
      name: 'Watched drop',
      source: folder,
      into: { movie: 'films', series: 'series' },
      watch: true,
    },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  try {
    // Written just now: the watcher would still wait for it to settle.
    await mkdir(`${folder}/Alien.1979.1080p`, { recursive: true });
    await writeFile(`${folder}/Alien.1979.1080p/Alien.1979.1080p.mkv`, 'video');

    await signInAt(page, '/arrivals');
    const check = page.getByRole('button', { name: 'Check now' });
    await expect(check).toBeEnabled();
    await check.click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Releases found: 1 submitted' }),
    ).toBeVisible();
  } finally {
    // The other tests expect no arrival folder.
    await request.delete(`/api/libraries/${id}`, { headers: AUTH_HEADERS });
  }
  // With the folder gone, so is the tab.
  await page.goto('/libraries');
  await expect(page.getByRole('link', { name: /^Arrivals/ })).toHaveCount(0);
});

test('Check now also reads an arrival folder that is not watched', async ({ page, request }) => {
  await removeArrivalFolders(request);
  const folder = incoming('arrivals-unwatched');
  await mkdir(`${folder}/Alien.1979.1080p`, { recursive: true });
  await writeFile(`${folder}/Alien.1979.1080p/Alien.1979.1080p.mkv`, 'video');
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: { name: 'Manual drop', source: folder, into: { movie: 'films', series: 'series' } },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  try {
    await signInAt(page, '/arrivals');
    const check = page.getByRole('button', { name: 'Check now' });
    // Nothing is watched, yet a folder to look at is enough.
    await expect(check).toBeEnabled();
    await check.click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Releases found: 1 submitted' }),
    ).toBeVisible();
  } finally {
    await request.delete(`/api/libraries/${id}`, { headers: AUTH_HEADERS });
  }
});

test('keeps the state filter in the address', async ({ page, request }) => {
  // The Arrivals tab exists only with an arrival folder.
  const folder = incoming('arrivals-filter');
  await mkdir(folder, { recursive: true });
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: { name: 'Filter drop', source: folder, into: { movie: 'films', series: 'series' } },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  try {
    await signInAt(page, '/arrivals?state=review');
    // Each tab carries the number of files it holds, which is part of its name.
    const filter = (name: string) =>
      page.getByRole('button', { name: new RegExp(`^${name}( \\d+)?$`) });
    await expect(filter('To validate')).toHaveAttribute('aria-pressed', 'true');

    await filter('Not recognized').click();
    await expect(page).toHaveURL(/\/arrivals\?state=unrecognized$/);
    await page.reload();
    await expect(filter('Not recognized')).toHaveAttribute('aria-pressed', 'true');

    await filter('All').click();
    await expect(page).toHaveURL(/\/arrivals$/);
  } finally {
    await request.delete(`/api/libraries/${id}`, { headers: AUTH_HEADERS });
  }
});

test('sets a series folder aside once, and shows the episode of another show set apart', async ({
  page,
  request,
}) => {
  const folder = incoming('arrivals-release');
  const pack = `${folder}/Sev.Pack.1080p`;
  await mkdir(pack, { recursive: true });
  // "Sev" is not close enough to "Severance" to be decided alone; "Zzz" finds nothing.
  for (const name of ['Sev.S01E01.mkv', 'Sev.S01E02.mkv', 'Zzz.S01E01.mkv']) {
    await writeFile(`${pack}/${name}`, 'video');
  }
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: { name: 'Release drop', source: folder, into: { movie: 'films', series: 'series' } },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await scanLibrary(request, id);

  await signIn(page);
  await page.goto('/arrivals');

  // One line for the release, the other show listed under it and tied to it.
  await expect(page.getByRole('button', { name: /^Sev\.Pack\.1080p/ })).toBeVisible();
  const aside = page.getByRole('list', { name: /set apart from Sev\.Pack\.1080p/ });
  await expect(aside.getByText('Zzz.S01E01.mkv')).toBeVisible();
  await expect(aside.getByText('Set apart')).toBeVisible();
  await expect(aside.getByText('linked to “Sev.Pack.1080p”')).toBeVisible();

  await page.getByRole('button', { name: /^Sev\.Pack\.1080p/ }).click();
  await expect(
    page.getByText('applies to the 2 files of this series in this folder'),
  ).toBeVisible();
  // Setting the release aside takes its two files along (a transfer would fill the series
  // library that another test counts).
  await page.getByRole('button', { name: 'Ignore' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'set aside' })).toBeVisible();

  // The set-apart episode still waits for its own decision.
  await expect(page.getByRole('button', { name: /Zzz\.S01E01\.mkv/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Sev\.Pack\.1080p/ })).toHaveCount(0);
});

test('validates a series folder once and transfers every episode of it', async ({
  page,
  request,
}) => {
  const folder = incoming('arrivals-validate');
  const pack = `${folder}/Sev.Pack.720p`;
  await mkdir(pack, { recursive: true });
  for (const name of ['Sev.S01E01.mkv', 'Sev.S01E02.mkv', 'Zzz.S01E01.mkv']) {
    await writeFile(`${pack}/${name}`, 'video');
  }
  // Its own destination: the shared series library is counted by another test.
  const shows = library('release-shows');
  await mkdir(shows, { recursive: true });
  const destination = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: { name: 'Release shows', source: shows, type: 'series' },
  });
  expect(destination.status()).toBe(201);
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: {
      name: 'Validate drop',
      source: folder,
      into: { movie: 'films', series: ((await destination.json()) as { id: string }).id },
    },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await scanLibrary(request, id);

  await signIn(page);
  await page.goto('/arrivals');
  await page.getByRole('button', { name: /^Sev\.Pack\.720p/ }).click();
  await page.getByRole('radio', { name: /Severance/ }).check();
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '1 other file of the release follows' }),
  ).toBeVisible();

  // Both episodes of the release went to the library, whatever the folders are called.
  const videos = async (): Promise<string[]> =>
    (await readdir(shows, { recursive: true })).filter((path) => path.endsWith('.mkv'));
  await expect.poll(async () => (await videos()).length).toBe(2);

  // The show of another title stays in Arrivals, set apart and untouched (the list of this
  // release only: another test leaves its own set-apart episode behind).
  const aside = page.getByRole('list', { name: /set apart from Sev\.Pack\.720p/ });
  await expect(aside.getByText('Zzz.S01E01.mkv')).toBeVisible();
});

test('files a special whose name gives no number as the episode picked', async ({
  page,
  request,
}) => {
  const folder = incoming('arrivals-special');
  await mkdir(folder, { recursive: true });
  await writeFile(`${folder}/Severance.OVA.720p.mkv`, 'video');
  const created = await request.post('/api/libraries', {
    headers: AUTH_HEADERS,
    data: { name: 'Special drop', source: folder, into: { movie: 'films', series: 'series' } },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await scanLibrary(request, id);

  await signIn(page);
  await page.goto('/arrivals');
  await page.getByRole('button', { name: /Severance\.OVA\.720p\.mkv/ }).click();
  await expect(page.getByRole('radio', { name: /Severance/ })).toBeChecked();

  // Nothing is refused before the choice: the episode is asked for, and "Validate" waits for it.
  const validate = page.getByRole('button', { name: 'Validate', exact: true });
  await expect(page.getByText('Choose an episode to see where the file would go.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(validate).toBeDisabled();
  await page.getByRole('combobox', { name: 'Season' }).selectOption({ label: 'Season 2' });
  await expect(validate).toBeDisabled();
  await page.getByRole('combobox', { name: 'Episode' }).selectOption('1');
  await expect(page.getByText(/s02e01.*\.mkv/)).toBeVisible();
  if (process.env.E2E_SHOT) {
    await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  }

  // Left as it was: the series specs count the episodes of this show.
  await page.getByRole('button', { name: 'Ignore', exact: true }).click();
  await expect(page.getByRole('button', { name: /Severance\.OVA/ })).toHaveCount(0);
});
