import { api } from './api.js';
import type { Library } from './libraries.js';
import type { CollectionDetail, ItemSort } from './collections.js';
import type { SortDirection } from './list-filters.js';

export type ItemState = 'review' | 'rename' | 'unrecognized' | 'incomplete' | 'ok';
/** What a list is narrowed to: one state, or one kind of missing file. */
export type ItemFilter = 'review' | 'rename' | 'unrecognized' | 'missing-nfo' | 'missing-artwork';
export const ITEM_FILTERS: readonly ItemFilter[] = [
  'review',
  'rename',
  'unrecognized',
  'missing-nfo',
  'missing-artwork',
];
/** A series library also filters its shows. Its tabs count shows, except the files that wait for a person. */
export type ShowFilter =
  ItemFilter | 'incomplete-versions' | 'missing-episodes' | 'missing-show-files';
export const SERIES_FILTERS: readonly ShowFilter[] = [
  ...ITEM_FILTERS,
  'incomplete-versions',
  'missing-episodes',
  'missing-show-files',
];
/** `multi-version` is no state (it combines with one) but is counted for its button. */
export type Counts = Readonly<Record<ShowFilter | 'multi-version' | 'all', number>>;

/** What a library holds, as `GET /api/libraries/{id}/items` lists it. */
export interface ImagesPresent {
  readonly poster: boolean;
  readonly fanart: boolean;
  readonly logo: boolean;
}

export interface LibraryItem {
  readonly id: string;
  readonly path: string;
  readonly state: ItemState;
  readonly kind: 'movie' | 'series' | null;
  readonly title: string | null;
  readonly year: number | null;
  readonly tmdbId: number | null;
  /** Series only; `episodeEnd` is the last episode of a file holding several. */
  readonly season: number | null;
  readonly episode: number | null;
  readonly episodeEnd: number | null;
  readonly resolution: string | null;
  /** `null`: the profile writes none, or it cannot be told. */
  readonly nfo: boolean | null;
  readonly poster: boolean | null;
  readonly fanart: boolean | null;
  readonly logo: boolean | null;
  /** An episode's own image (`<file>-thumb.jpg`); `null` for any other file. */
  readonly thumb: boolean | null;
  /** Movie images the profile writes that TMDB has none of: their flag reads as there, but nothing is. */
  readonly unavailable: readonly ('poster' | 'fanart' | 'logo')[];
  /** What settles it: `GET /api/entries/{id}`. */
  readonly entryId: string | null;
  /** The folder it came in; files sharing it and `cluster` are validated together. `null`: not told. */
  readonly release: string | null;
  readonly cluster: number | null;
  /** How many files validating this one settles, the whole release even past the page read. */
  readonly releaseFiles: number | null;
}

export type Hdr = 'dolby-vision' | 'hdr10-plus' | 'hdr10' | 'hlg';

/** What `ffprobe` read of a file; `null` where it was not read yet. */
export interface ProbedFile {
  readonly video: string | null;
  readonly audio: string | null;
  readonly hdr: Hdr | null;
  readonly audioLanguages: readonly string[];
  readonly subtitleLanguages: readonly string[];
  readonly size: number;
  /** Why `ffprobe` could not read the file (a damaged one), `null` when it did. */
  readonly unreadable: string | null;
}

/** A subtitle file beside a video; `language` is ISO 639-1, `null` when its name names none known. */
export interface ExternalSubtitle {
  readonly language: string | null;
  readonly forced: boolean;
  readonly sdh: boolean;
}

/** One file of a movie, as a list names it. */
export interface Version {
  readonly id: string;
  readonly path: string;
  readonly state: ItemState;
  readonly resolution: string | null;
  readonly nfo: boolean | null;
  readonly entryId: string | null;
  readonly file: ProbedFile | null;
  /** The subtitle files beside the file, read from the disk by a page of one item; absent in a list. */
  readonly subtitles?: readonly ExternalSubtitle[];
}

/** An entry of a list: a movie is one, with a version per file; its state is the worst of them. */
export interface ListedItem extends LibraryItem {
  readonly versions: readonly Version[];
}

/** The page of one item: the work as TMDB knows it, and the file as `ffprobe` read it. */
export interface ItemDetail extends LibraryItem {
  readonly overview: string | null;
  readonly runtime: number | null;
  /** The vote averages out of 10; IMDb's only when the server has it. */
  readonly ratings: {
    readonly tmdb: { readonly value: number; readonly votes: number } | null;
    readonly imdb: { readonly value: number; readonly votes: number } | null;
  };
  readonly genres: readonly string[];
  readonly posterPath: string | null;
  readonly backdropPath: string | null;
  readonly logoPath: string | null;
  /** Which images are on the disk; `null` when they cannot be changed (no image written, no folder). */
  readonly images: ImagesPresent | null;
  readonly file: ProbedFile | null;
  /** The files of the work (an episode: itself alone), each with what `ffprobe` read of it. */
  readonly versions: readonly Version[];
  /** The NFO files the profile expects for the work, and whether each is on the disk. */
  readonly nfoFiles: readonly { readonly path: string; readonly present: boolean }[];
  /** A movie of a library that writes NFO: its collection and what can be chosen; else `null`. */
  readonly collectionChoice: CollectionDetail | null;
}

export interface ScanProgress {
  readonly phase: 'discover' | 'read' | 'identify' | 'plan';
  readonly found: number;
  readonly done: number;
  readonly total: number;
  readonly current: string | null;
  readonly idleSeconds: number;
}

/** Where a transfer is: files settled out of the files it goes through. */
export interface TransferProgress {
  readonly done: number;
  readonly total: number;
  readonly current: string | null;
}

export interface ItemsPage {
  readonly library: {
    readonly writes: {
      readonly nfo: boolean;
      readonly artwork: boolean;
      readonly logo: boolean;
      readonly thumb: boolean;
    };
    /** The library files its movies under collections: it writes NFO. */
    readonly collections: boolean;
    /** Identified movies a series library holds (an anime library), listed with `kind: 'movie'`. */
    readonly movies: number;
  };
  /** `null` until a scan of the source has ended. */
  readonly scannedAt: string | null;
  readonly scan: {
    readonly jobId: string;
    readonly status: 'queued' | 'running';
    readonly progress: ScanProgress | null;
    /** The transfer this scan waits behind, if any. */
    readonly transfer: TransferProgress | null;
  } | null;
  /** The transfer going on, whichever batch it belongs to. */
  readonly transfer: TransferProgress | null;
  readonly counts: Counts;
  readonly total: number;
  /** `total` as a validation settles it: a release's episodes count once. */
  readonly groups: number;
  readonly items: readonly ListedItem[];
}

export const PAGE_SIZE = 50;

/** What the server takes in one selection (`MAX_SELECTION`): "select everything" is offered up to it. */
export const MAX_SELECTION = 5000;

export interface ItemsQuery {
  /** A series library's movies, listed as a movie library lists its own. */
  readonly kind?: 'movie' | undefined;
  readonly state?: ItemFilter | undefined;
  /** Only the movies held in several versions, whatever the state. */
  readonly multi?: boolean | undefined;
  /** Only the movies filed under this collection (`tmdb:<id>` or `custom:<name>`). */
  readonly collection?: string | undefined;
  readonly sort?: ItemSort | undefined;
  /** Left out for the sort's own first direction. */
  readonly dir?: SortDirection | undefined;
  readonly q?: string | undefined;
  readonly limit: number;
  readonly offset?: number;
}

export function itemsUrl(
  libraryId: string,
  { kind, state, multi, collection, sort, dir, q, limit, offset }: ItemsQuery,
): string {
  const parameters = [
    ...(kind ? [`kind=${kind}`] : []),
    ...(state ? [`state=${state}`] : []),
    ...(multi ? ['multi=true'] : []),
    ...(collection ? [`collection=${encodeURIComponent(collection)}`] : []),
    ...(sort && sort !== 'title' ? [`sort=${sort}`] : []),
    ...(dir ? [`dir=${dir}`] : []),
    ...(q?.trim() ? [`q=${encodeURIComponent(q.trim())}`] : []),
    `limit=${limit}`,
    ...(offset ? [`offset=${offset}`] : []),
  ];
  return `/api/libraries/${libraryId}/items?${parameters.join('&')}`;
}

/**
 * What a series library shows: its tree of shows, or (`?vue=films`) the movies it holds, which the
 * tree leaves out; an anime library takes both kinds. Only when there are movies to show: a link
 * kept from before reads as the shows. `undefined` for a movie library, which has no such choice.
 */
export function seriesView(
  type: 'movie' | 'series' | null | undefined,
  asked: string | null,
  movies: number,
): 'shows' | 'movies' | undefined {
  if (type !== 'series') {
    return undefined;
  }
  return asked === 'films' && movies > 0 ? 'movies' : 'shows';
}

/** What a version of a show holds of the episodes all the versions hold together. */
export interface Coverage {
  /** `null`: a file whose name says no size, a version only beside another of its episode. */
  readonly resolution: string | null;
  readonly covered: number;
  readonly total: number;
  /** A shortfall needs no follow-up: a season released in pieces, or one the owner accepted. */
  readonly accepted: boolean;
}

/** The NFO of some files: how many the profile wants and how many are there. */
export interface NfoTally {
  readonly expected: number;
  readonly present: number;
}

/** A show of a series library: `missing` is `null` until it was counted. */
export interface Show {
  readonly tmdbId: number;
  readonly title: string | null;
  readonly year: number | null;
  readonly seasons: number;
  /** Distinct episodes: two versions of one count once. */
  readonly episodes: number;
  readonly versions: readonly Coverage[];
  /** Episodes with a version whose own NFO is missing. */
  readonly episodesLackingNfo: number;
  readonly missing: number | null;
  /** Episodes to rename, and to refresh (NFO or image missing): what the show's checkbox runs. */
  readonly rename: number;
  readonly refresh: number;
  /** Files "Add the version to the name" could still take: 0 leaves the action off. */
  readonly nameable: number;
  /** The show's own files; `null`: the profile does not write it, or it was not looked at yet. */
  readonly nfo: boolean | null;
  readonly poster: boolean | null;
  readonly fanart: boolean | null;
  readonly logo: boolean | null;
  /** Show images the profile writes that TMDB has none of: neither there nor missing. */
  readonly unavailable: readonly ('poster' | 'fanart' | 'logo')[];
}

export type EpisodeState = 'present' | 'missing' | 'unaired' | 'extra';

export interface ShowEpisode {
  readonly season: number;
  readonly episode: number;
  readonly title: string | null;
  readonly airDate: string | null;
  /** TMDB's synopsis and length in minutes. */
  readonly overview: string | null;
  readonly runtime: number | null;
  readonly state: EpisodeState;
  /** The files that hold it, one per version. */
  readonly versions: readonly LibraryItem[];
  readonly nfo: NfoTally;
}

export interface ShowSeason {
  readonly season: number;
  readonly name: string | null;
  readonly posterPath: string | null;
  /** The season's poster file is on the disk; `null`: not written, or not looked at yet. */
  readonly poster: boolean | null;
  readonly missing: number;
  /** Every version of the show against this season's episodes: one absent from it holds none. */
  readonly versions: readonly Coverage[];
  /** The owner accepted the versions of this season as they are, its files unchanged since. */
  readonly acknowledged: boolean;
  readonly nfo: NfoTally;
  readonly episodes: readonly ShowEpisode[];
}

/** The page of a show, season by season, as `GET /api/libraries/{id}/shows/{tmdbId}` gives it. */
export interface ShowDetail {
  readonly tmdbId: number;
  readonly title: string | null;
  readonly year: number | null;
  readonly overview: string | null;
  readonly ratings: {
    readonly tmdb: { readonly value: number; readonly votes: number } | null;
    readonly imdb: { readonly value: number; readonly votes: number } | null;
  };
  readonly genres: readonly string[];
  readonly posterPath: string | null;
  readonly backdropPath: string | null;
  readonly logoPath: string | null;
  readonly images: ImagesPresent | null;
  readonly status: string | null;
  /** `false` when TMDB could not be asked: only the files are listed, nothing is missing. */
  readonly determined: boolean;
  readonly missing: number | null;
  /** Episodes TMDB lists (specials left out): the total `missing` is read against; `null` as it. */
  readonly known: number | null;
  readonly seasons: readonly ShowSeason[];
}

export interface ShowsQuery {
  readonly q?: string | undefined;
  readonly missing?: boolean | undefined;
  readonly incomplete?: boolean | undefined;
  /** Only the shows holding a file of this state (or lacking this kind of file). */
  readonly state?: ItemFilter | 'incomplete-versions' | undefined;
  /** Only the shows held in several versions, whatever the state. */
  readonly multi?: boolean | undefined;
  readonly sort?: 'title' | 'year' | 'missing' | undefined;
  /** Left out for the sort's own first direction. */
  readonly dir?: SortDirection | undefined;
  readonly limit: number;
  readonly offset?: number;
}

export function showsUrl(
  libraryId: string,
  { q, missing, incomplete, state, multi, sort, dir, limit, offset }: ShowsQuery,
): string {
  const parameters = [
    ...(q?.trim() ? [`q=${encodeURIComponent(q.trim())}`] : []),
    ...(missing ? ['missing=true'] : []),
    ...(incomplete ? ['incomplete=true'] : []),
    ...(state ? [`state=${state}`] : []),
    ...(multi ? ['multi=true'] : []),
    ...(sort && sort !== 'title' ? [`sort=${sort}`] : []),
    ...(dir ? [`dir=${dir}`] : []),
    `limit=${limit}`,
    ...(offset ? [`offset=${offset}`] : []),
  ];
  return `/api/libraries/${libraryId}/shows?${parameters.join('&')}`;
}

/** `S01E02`, or `S01E02-E03` for a file holding several episodes. */
export function episodeLabel(
  season: number | null,
  episode: number | null,
  episodeEnd: number | null = null,
): string {
  if (season === null || episode === null) {
    return '';
  }
  const two = (n: number): string => String(n).padStart(2, '0');
  return `S${two(season)}E${two(episode)}${episodeEnd === null ? '' : `-E${two(episodeEnd)}`}`;
}

/** Files that wait for a person: they have no show to sit under. */
export const isSettling = (item: Pick<LibraryItem, 'state'>): boolean =>
  item.state === 'review' || item.state === 'unrecognized';

/** Files validated together: one release's episodes of one series, or a file alone. */
export interface SettleGroup {
  readonly key: string;
  /** The folder's path, or the file's own when it stands alone. */
  readonly name: string;
  readonly items: readonly LibraryItem[];
  /** Files the validation settles: the server's count, since the list holds only its first page. */
  readonly files: number;
  /** Another series than the main one of its folder. */
  readonly detached: boolean;
}

/** Only episodes are validated as a release (the server leaves movies alone). */
export const settleKey = (
  item: Pick<LibraryItem, 'release' | 'kind' | 'path'> & { readonly cluster: number | null },
): string =>
  item.release !== null && item.cluster !== null && item.kind === 'series'
    ? `${item.release}|${item.cluster}`
    : item.path;

/** Groups the files that wait for a person the way the server settles them, in order of appearance. */
export function groupSettling(items: readonly LibraryItem[]): SettleGroup[] {
  const groups = new Map<string, LibraryItem[]>();
  for (const item of items) {
    const key = settleKey(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups].map(([key, files]) => {
    const [first] = files;
    return {
      key,
      name:
        (first?.releaseFiles ?? files.length) > 1 && first?.release
          ? first.release
          : (first?.path ?? key),
      items: files,
      files: Math.max(files.length, first?.releaseFiles ?? 1),
      detached: (first?.cluster ?? 0) > 0,
    };
  });
}

/** What a dry run of a selection says of one file: each operation, checked and not run. */
export interface ReportOperation {
  readonly type: 'transfer' | 'write-file' | 'download';
  readonly role: string | null;
  readonly source: string | null;
  readonly destination: string;
  readonly status: 'done' | 'failed' | 'skipped';
  readonly error: {
    readonly code: string;
    readonly params?: Readonly<Record<string, string | number>>;
  } | null;
}

/** A subtitle of a release's `Subs` folder the plan leaves where it is. */
export interface LeftBehind {
  readonly path: string;
  readonly reason: 'language-unknown' | 'language-taken';
}

export interface RunReport {
  readonly batchId: string;
  readonly items: readonly {
    readonly entryId: string;
    readonly results: readonly ReportOperation[];
    readonly leftBehind?: readonly LeftBehind[];
  }[];
  /** Items of the selection with nothing to do. */
  readonly skipped: readonly string[];
}

/** Only a video to rename or a file to complete has something to run. */
export const canRun = (item: Pick<LibraryItem, 'state'>): boolean =>
  item.state === 'rename' || item.state === 'incomplete';

/** The picture sizes offered when naming a version by hand, the highest first. */
export const PICTURE_SIZES = ['2160p', '1440p', '1080p', '720p', '576p', '480p'] as const;

/** Naming a version: the size to use (chosen by hand, or the one the name says). */
export interface VersionRequest {
  /** `undefined`: the server reads it from the file name, then from the file. */
  readonly screenSize?: string;
}

const versionBody = (version: VersionRequest | undefined) =>
  version === undefined
    ? {}
    : {
        version: true,
        ...(version.screenSize !== undefined && { screenSize: version.screenSize }),
      };

/** The size to start from for an item: the one its name says, when it is one that can be picked. */
export const sizeOfItem = (item: Pick<LibraryItem, 'resolution'>): string =>
  PICTURE_SIZES.find((size) => size === item.resolution) ?? '';

/** The file's name already ends with its size (`Dune (2021) - 2160p.mkv`): naming it again changes nothing. */
export const hasVersionLabel = (item: Pick<LibraryItem, 'path' | 'resolution'>): boolean =>
  item.resolution !== null && new RegExp(` - ${item.resolution}\\.[^./]+$`, 'i').test(item.path);

/**
 * A movie or an episode can be asked to name its version (`- 2160p`) whatever its state: the size
 * is the one its file name says, then the one read from the file, or one chosen by hand. Not when
 * its name already says it: the server would answer that there is nothing to do.
 */
export const canNameVersion = (
  item: Pick<LibraryItem, 'kind' | 'entryId' | 'state' | 'path' | 'resolution'>,
): boolean =>
  item.kind !== null &&
  item.entryId !== null &&
  item.state !== 'review' &&
  item.state !== 'unrecognized' &&
  !hasVersionLabel(item);

/** A list entry (it carries its versions), as opposed to the bare file of a show's episode. */
export const isListed = (item: LibraryItem): item is ListedItem => 'versions' in item;

/**
 * The files an entry asks to run in a mode: its versions in that state, each as an item of its own
 * (an entry holds a movie, and "Rename" takes the versions that need it).
 */
export function versionsToRun(item: ListedItem, mode: 'rename' | 'refresh'): LibraryItem[] {
  const state = mode === 'rename' ? 'rename' : 'incomplete';
  return eachVersion(item, (version) => version.state === state);
}

/** The versions of an entry as items of their own, the ones `keep` accepts. */
function eachVersion(
  item: ListedItem,
  keep: (version: ListedItem['versions'][number]) => boolean,
): LibraryItem[] {
  return item.versions.filter(keep).map((version) => ({
    ...item,
    id: version.id,
    path: version.path,
    state: version.state,
    resolution: version.resolution,
    nfo: version.nfo,
    entryId: version.entryId,
  }));
}

/**
 * The files of an entry that can be asked to name their version: each version on its own, since one
 * already named (`- 2160p`) has nothing to do while its sibling may.
 */
export const versionsToName = (item: ListedItem): LibraryItem[] =>
  eachVersion(item, () => true).filter(canNameVersion);

/**
 * A show image TMDB has none of, shown as unavailable rather than missing. A file on the disk wins:
 * one added by hand since the scan is there, whatever the scan said.
 */
export const lacksOnTmdb = (show: Show, kind: 'poster' | 'fanart' | 'logo'): boolean =>
  show.unavailable.includes(kind) && show[kind] !== true;

/** An episode's thumbnail across its versions: missing if any version lacks it, `null` if none writes one. */
export function thumbOf(versions: readonly Pick<LibraryItem, 'thumb'>[]): boolean | null {
  const told = versions.filter((version) => version.thumb !== null);
  return told.length === 0 ? null : told.every((version) => version.thumb === true);
}

/** An episode's NFO across its versions: missing if any version lacks it, `null` if none writes one. */
export function nfoOf(versions: readonly Pick<LibraryItem, 'nfo'>[]): boolean | null {
  const told = versions.filter((version) => version.nfo !== null);
  return told.length === 0 ? null : told.every((version) => version.nfo === true);
}

/** A selection split by what it asks: "Rename" takes the first, "Refresh" the second. */
export function partition(items: readonly Pick<LibraryItem, 'id' | 'state'>[]): {
  readonly rename: string[];
  readonly refresh: string[];
} {
  return {
    rename: items.filter(({ state }) => state === 'rename').map(({ id }) => id),
    refresh: items.filter(({ state }) => state === 'incomplete').map(({ id }) => id),
  };
}

/** What a report amounts to: the videos moved, the files written, and what would not be. */
export function tally(report: Pick<RunReport, 'items'>): {
  transfers: number;
  written: number;
  skipped: number;
  failed: number;
} {
  const results = report.items.flatMap(({ results: operations }) => operations);
  const count = (keep: (r: ReportOperation) => boolean): number => results.filter(keep).length;
  return {
    transfers: count(({ type, status }) => type === 'transfer' && status !== 'skipped'),
    written: count(({ type, status }) => type !== 'transfer' && status !== 'skipped'),
    skipped: count(({ status }) => status === 'skipped'),
    failed: count(({ status }) => status === 'failed'),
  };
}

/** The most a list request may ask for (the API refuses more). */
export const MAX_PAGE = 200;

/**
 * Reads the first `limit` lines of a list, `MAX_PAGE` at a time: "Show more" grows past what one
 * request may ask for. The first answer gives everything but the lines (counts, total…).
 */
export async function inChunks<
  T extends { readonly total: number; readonly items: readonly unknown[] },
>(limit: number, read: (limit: number, offset: number) => Promise<T>): Promise<T> {
  const first = await read(Math.min(limit, MAX_PAGE), 0);
  const items = [...first.items];
  while (items.length < limit && items.length < first.total) {
    const next = await read(Math.min(limit - items.length, MAX_PAGE), items.length);
    if (next.items.length === 0) {
      break;
    }
    items.push(...next.items);
  }
  return { ...first, items };
}

export const libraryItems = {
  preview: (libraryId: string, items: readonly string[], version?: VersionRequest) =>
    api.post<RunReport>(`/api/libraries/${libraryId}/execute`, {
      items,
      dryRun: true,
      ...versionBody(version),
    }),
  run: (libraryId: string, items: readonly string[], version?: VersionRequest) =>
    api.post<{ skipped: readonly string[] }>(`/api/libraries/${libraryId}/execute`, {
      items,
      ...versionBody(version),
    }),
  page: (libraryId: string, query: ItemsQuery) =>
    inChunks(query.limit, (limit, offset) =>
      api.get<ItemsPage>(itemsUrl(libraryId, { ...query, limit, offset })),
    ),
  shows: (libraryId: string, query: ShowsQuery) =>
    inChunks(query.limit, (limit, offset) =>
      api.get<{ total: number; items: readonly Show[] }>(
        showsUrl(libraryId, { ...query, limit, offset }),
      ),
    ),
  show: (libraryId: string, tmdbId: number) =>
    api.get<ShowDetail>(`/api/libraries/${libraryId}/shows/${tmdbId}`),
  /** Accept a season's versions as they are, or count them again. */
  acceptSeason: (libraryId: string, tmdbId: number, season: number, accept: boolean) => {
    const url = `/api/libraries/${libraryId}/shows/${tmdbId}/seasons/${season}/versions/accepted`;
    return accept ? api.put<undefined>(url) : api.delete<undefined>(url);
  },
  detail: (libraryId: string, itemId: string) =>
    api.get<ItemDetail>(`/api/libraries/${libraryId}/items/${itemId}`),
  /** Where a scan is, without the counts and the page around it. */
  scan: (jobId: string) =>
    api.get<{
      readonly status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
      readonly progress: ScanProgress | null;
      readonly transfer: TransferProgress | null;
    }>(`/api/jobs/${jobId}`),
};

/**
 * Whole percent of the reading of names or of the identification, once the walk of the folder has told how many files. The
 * planning that follows (details fetched for every work) has no count: the bar must not sit at 100%.
 */
export function scanPercent(progress: ScanProgress | null): number | undefined {
  return (progress?.phase === 'read' || progress?.phase === 'identify') && progress.total > 0
    ? Math.min(100, Math.floor((progress.done / progress.total) * 100))
    : undefined;
}

/** Past this, the page says the scan is still running rather than leave a bar that does not move. */
export const STALLED_SECONDS = 60;
export const isStalled = (progress: ScanProgress | null): boolean =>
  (progress?.idleSeconds ?? 0) >= STALLED_SECONDS;

/** A scan that failed and that nothing newer has replaced. */
export const lastScanFailed = (library: Pick<Library, 'lastScan' | 'scanning'>): boolean =>
  !library.scanning && library.lastScan?.status === 'failed';

/** The statuses TMDB gives a series, as the catalog names them; any other is shown as it came. */
const SHOW_STATUS = {
  'Returning Series': 'web.library.show.status.returning',
  Planned: 'web.library.show.status.planned',
  'In Production': 'web.library.show.status.in-production',
  Ended: 'web.library.show.status.ended',
  Canceled: 'web.library.show.status.canceled',
  Pilot: 'web.library.show.status.pilot',
} as const;

export const showStatusKey = (
  status: string,
): (typeof SHOW_STATUS)[keyof typeof SHOW_STATUS] | undefined =>
  Object.hasOwn(SHOW_STATUS, status) ? SHOW_STATUS[status as keyof typeof SHOW_STATUS] : undefined;

/** What a selection of movies or shows can be asked: the same three for both lists. */
export type BulkAction = 'rename' | 'refresh' | 'version';
