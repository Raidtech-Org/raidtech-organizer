import { api } from './api.js';
import { baseName } from './paths.js';
import { nullIfBlank, thresholdOf, type Metadata, type Mode, type Naming } from './settings.js';

export type LibraryKind = 'movie' | 'series';
/** The ids of the libraries an arrival folder sends its releases to. */
export interface LibraryInto {
  readonly movie?: string;
  readonly series?: string;
  /** A typed library of either type taking the anime movies and shows, ahead of the two above. */
  readonly anime?: string;
}

/** A library's own folder and file names, a type at a time (see `POST /api/naming/preview`). */
export interface LibraryNames {
  readonly movieFolder?: string;
  readonly movieFile?: string;
  readonly seriesFolder?: string;
  readonly seasonFolder?: string;
  readonly episodeFile?: string;
}

/** The names of a type, in the order the form shows them. */
export const NAME_FIELDS = {
  movie: ['movieFolder', 'movieFile'],
  series: ['seriesFolder', 'seasonFolder', 'episodeFile'],
} as const satisfies Record<LibraryKind, readonly (keyof LibraryNames)[]>;

/**
 * Where "use custom naming masks" starts from: what the standard naming writes without an id, so a
 * person edits a name that already works rather than an empty field.
 */
export const STARTING_NAMES: Required<LibraryNames> = {
  movieFolder: '{title} ({year})',
  movieFile: '{title} ({year})',
  seriesFolder: '{title} ({year})',
  seasonFolder: 'Season {season:02}',
  episodeFile: '{title} ({year}) - s{season:02}e{episode:02}',
};

/** What `POST /api/naming/preview` answers: a path is its folders then the file, as it would be written. */
export interface NamingPreview {
  readonly complete: NamingPaths;
  readonly bare: NamingPaths;
  readonly warnings: readonly {
    readonly code: 'movie-file-not-in-folder-name';
    readonly params: Readonly<Record<string, string>>;
  }[];
}
export interface NamingPaths {
  readonly movie: readonly string[];
  readonly episode: readonly string[];
}

/** What `GET /api/libraries` returns. A field that is `null` follows the global setting. */
export interface Library {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  /** A library organized in place has a type; an arrival folder has `into`. */
  readonly type?: LibraryKind | null;
  readonly into?: LibraryInto | null;
  readonly naming: Naming | null;
  readonly metadata: Metadata | null;
  /** Its own names, when it writes them itself; `null`: the standard ones. */
  readonly names: LibraryNames | null;
  readonly mode: Mode | null;
  readonly threshold: number | null;
  readonly watch: boolean;
  /** The latest scan of the whole source, whatever became of it. */
  readonly lastScan: {
    readonly jobId: string;
    readonly status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  } | null;
  /** A scan of the whole source is queued or running. */
  readonly scanning: boolean;
}

/**
 * What `POST`/`PATCH /api/libraries` take; on a PATCH, `null` unsets a field. A library organized
 * in place carries `type` and no `mode`, an arrival folder `into` and no `naming` nor `metadata`.
 */
export interface LibraryBody {
  name: string;
  source: string;
  type?: LibraryKind;
  into?: LibraryInto;
  naming?: Naming | null;
  metadata?: Metadata | null;
  names?: LibraryNames | null;
  mode?: Mode | null;
  threshold?: number | null;
  watch?: boolean;
}

/** Everything the libraries pages ask of the server, in one place so a change of contract is too. */
export interface LibraryApi {
  list(): Promise<Library[]>;
  create(body: LibraryBody): Promise<Library>;
  update(id: string, body: Partial<LibraryBody>): Promise<Library>;
  remove(id: string): Promise<void>;
  /** Checks names and shows what they give; refuses what cannot be used, with the core's code. */
  previewNames(names: LibraryNames): Promise<NamingPreview>;
  /** Starts the analysis of the library's source folder; the job id follows it. */
  scan(id: string): Promise<{ readonly id: string }>;
  /**
   * Reads one folder (a movie, a show, a season) again; the rest of the library is kept. With a
   * `candidate`, its files are named after that work instead of the one the analysis would find.
   */
  rescan(id: string, path: string, candidate?: unknown): Promise<{ readonly id: string }>;
  /** Stops a scan (or any analysis) that is queued or running; nothing is stored. */
  cancelJob(jobId: string): Promise<unknown>;
}

export const libraryApi: LibraryApi = {
  list: () => api.get('/api/libraries'),
  create: (body) => api.post('/api/libraries', body),
  update: (id, body) => api.patch(`/api/libraries/${id}`, body),
  remove: (id) => api.delete(`/api/libraries/${id}`),
  previewNames: (names) => api.post('/api/naming/preview', { names }),
  scan: (id) => api.post(`/api/libraries/${id}/scan`),
  rescan: (id, path, candidate) =>
    api.post(`/api/libraries/${id}/rescan`, {
      path,
      ...(candidate !== undefined && { candidate }),
    }),
  cancelJob: (jobId) => api.post(`/api/jobs/${jobId}/cancel`),
};

// The web does not import the core. `THRESHOLD_DEFAULT` mirrors `DEFAULT_THRESHOLD` (core,
// `matching/config.ts`; a server test holds them equal). The form offers 50 and up, narrower than the
// API's 0 to 100: below 50 a match is a guess, and the config file still allows it.
export const THRESHOLD_MIN = 50;
export const THRESHOLD_MAX = 100;
export const THRESHOLD_DEFAULT = 85;

/** A library organized in place is its own destination; an arrival folder sends elsewhere. */
export type LibraryGroup = 'in-place' | 'arrival';

export const groupOf = (library: Pick<Library, 'type'>): LibraryGroup =>
  library.type ? 'in-place' : 'arrival';

export interface LibraryForm {
  group: LibraryGroup;
  name: string;
  source: string;
  /** In place only. */
  type: LibraryKind;
  /** Arrival only: the ids of the libraries it sends to. */
  /** `''`: this kind is not sent anywhere (someone may keep only movies, or only series). */
  into: { movie: string; series: string; anime: string };
  /** In place only; `''` follows the global setting. */
  naming: Naming | '';
  metadata: Metadata | '';
  /** In place only: the names are the library's own, for its type. */
  ownNames: boolean;
  /** Every name starts filled in; only those of the library's type are sent. */
  names: Required<LibraryNames>;
  /** Arrival only; `''` follows the global mode. */
  mode: Mode | '';
  /** Follow the global threshold instead of `threshold`. */
  defaultThreshold: boolean;
  threshold: number;
  watch: boolean;
}

export function libraryForm(
  library: Library | undefined,
  group: LibraryGroup = library ? groupOf(library) : 'in-place',
  /** Libraries organized in place, to preselect the destinations of a new arrival folder. */
  typed: readonly Library[] = [],
): LibraryForm {
  const first = (kind: LibraryKind): string => typed.find((one) => one.type === kind)?.id ?? '';
  return {
    group,
    name: library?.name ?? '',
    source: library?.source ?? '',
    type: library?.type ?? 'movie',
    // No anime library by default: anime goes with its kind until someone names one.
    into: library?.into
      ? {
          movie: library.into.movie ?? '',
          series: library.into.series ?? '',
          anime: library.into.anime ?? '',
        }
      : { movie: first('movie'), series: first('series'), anime: '' },
    naming: library?.naming ?? '',
    metadata: library?.metadata ?? '',
    ownNames: library?.names != null,
    names: { ...STARTING_NAMES, ...library?.names },
    mode: library?.mode ?? '',
    defaultThreshold: library?.threshold == null,
    threshold: library?.threshold ?? THRESHOLD_DEFAULT,
    watch: library?.watch ?? false,
  };
}

/** The last segment of a path: what a library is called when its owner did not name it. */
export const folderName = baseName;

/**
 * What to send; `invalid` names the first thing refused. Only the fields of the library's group
 * are sent, and its `type` only on creation: a library never changes group. A blank field is
 * `null` on a PATCH (it unsets the value) and left out of a POST, where there is nothing to unset.
 */
export function libraryBody(
  form: LibraryForm,
  creating: boolean,
): LibraryBody | { invalid: 'source' | 'into' | 'threshold' | 'names' } {
  const source = form.source.trim();
  if (!source.startsWith('/')) {
    return { invalid: 'source' };
  }
  const threshold = form.defaultThreshold ? null : thresholdOf(String(form.threshold));
  if (threshold === undefined) {
    return { invalid: 'threshold' };
  }
  const body: LibraryBody = {
    name: nullIfBlank(form.name) ?? folderName(source),
    source,
    threshold,
    watch: form.watch,
  };
  if (form.group === 'in-place') {
    body.naming = form.naming === '' ? null : form.naming;
    body.metadata = form.metadata === '' ? null : form.metadata;
    if (form.ownNames) {
      // A type's names go together, and only those of the library's own type are written.
      const names = Object.fromEntries(
        NAME_FIELDS[form.type].map((field) => [field, form.names[field].trim()]),
      ) as LibraryNames;
      if (Object.values(names).some((name) => name === '')) {
        return { invalid: 'names' };
      }
      body.names = names;
    } else {
      body.names = null;
    }
    if (creating) {
      body.type = form.type;
    }
  } else {
    // One kind is enough: the other is a library its owner does not keep.
    const into = {
      ...(form.into.movie !== '' && { movie: form.into.movie }),
      ...(form.into.series !== '' && { series: form.into.series }),
      ...(form.into.anime !== '' && { anime: form.into.anime }),
    };
    if (Object.keys(into).length === 0) {
      return { invalid: 'into' };
    }
    body.into = into;
    body.mode = form.mode === '' ? null : form.mode;
  }
  return creating
    ? (Object.fromEntries(
        Object.entries(body).filter(([, value]) => value !== null),
      ) as unknown as LibraryBody)
    : body;
}
