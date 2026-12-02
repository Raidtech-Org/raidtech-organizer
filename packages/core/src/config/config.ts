import { constants } from 'node:fs';
import { access, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isCollection, isScalar, isMap, parseDocument, type Document } from 'yaml';
import { z } from 'zod';
import { namingProblem } from '../profiles/naming.js';
import { errnoCode, KinoshelfError } from '../errors.js';

/** A web address: a notification or a media server is never reached through `file:` or `ftp:`. */
const httpUrl = z.url({ protocol: /^https?$/ });

const pathMappingSchema = z.strictObject({
  /** A folder as Kinoshelf sees it… */
  from: z.string().min(1),
  /** …and as the media server sees it. */
  to: z.string().min(1),
});

const mediaServerSchema = z.strictObject({
  url: httpUrl,
  /** Only when the media server sees the folders under other paths than Kinoshelf. */
  paths: z.array(pathMappingSchema).optional(),
});

const webhookSchema = z.strictObject({
  /** Secrets often live in it (Discord, Gotify's `?token=`): never logged in full. */
  url: httpUrl,
  /** `generic` posts Kinoshelf's own JSON; the others speak the service's own format. */
  format: z.enum(['generic', 'gotify', 'ntfy', 'discord']).optional(),
  /** What this target hears about. Default: `transferred` and `failed`. */
  on: z
    .array(z.enum(['transferred', 'failed', 'needs-review']))
    .min(1)
    .optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

const watchSchema = z.strictObject({
  /** Seconds a file must stay unchanged before it is submitted: a copy in progress keeps moving. */
  settleSeconds: z.number().int().min(0).optional(),
  /** 0 (default) listens for changes; above, scans every N seconds (network shares send none). */
  pollSeconds: z.number().int().min(0).optional(),
  /** Transfer what is matched with confidence, instead of leaving everything to validation. */
  apply: z.boolean().optional(),
});

/** Stable, URL-safe: it names a library in the API and in the jobs it started. */
export const LIBRARY_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

const namingSchema = z.enum(['with-id', 'no-id']);
const namesSchema = z.strictObject({
  movieFolder: z.string().min(1).optional(),
  movieFile: z.string().min(1).optional(),
  seriesFolder: z.string().min(1).optional(),
  seasonFolder: z.string().min(1).optional(),
  episodeFile: z.string().min(1).optional(),
});
const metadataSchema = z.enum(['none', 'nfo']);

const libraryKindSchema = z.enum(['movie', 'series']);

/**
 * Two kinds of library, told apart by which of `type` / `into` is set. A typed one is organized in
 * place: its source is where the works of that type live, so it is also a destination (`move`
 * implied). One with `into` is an arrival folder, never a destination: what lands in it goes to
 * the typed libraries it names, with its own mode.
 */
const librarySchema = z
  .strictObject({
    id: z.string().regex(LIBRARY_ID_PATTERN),
    name: z.string().min(1),
    source: z.string().min(1),
    type: libraryKindSchema.optional(),
    /**
     * Ids of typed libraries, one per kind it sends to. A kind left out is one the owner does not
     * keep: its files wait in Arrivals with the reason instead of going to another library.
     * `anime` names a typed library (of either type) that takes the anime movies and shows
     * (`isAnime`) side by side, ahead of `movie` and `series`.
     */
    into: z
      .strictObject({
        movie: z.string().min(1).optional(),
        series: z.string().min(1).optional(),
        anime: z.string().min(1).optional(),
      })
      .optional(),
    /** Typed libraries only: an arrival folder takes the naming and metadata of its destination. */
    naming: namingSchema.optional(),
    metadata: metadataSchema.optional(),
    /**
     * Typed libraries only: the library's own folder and file names (`naming` gives the others).
     * Checked by `checkNaming` when the config is read, so a name that is not usable never gets saved.
     */
    names: namesSchema.optional(),
    /** Arrival folders only (default `copy`): a typed library is organized in place. */
    mode: z.enum(['copy', 'hardlink', 'move']).optional(),
    threshold: z.number().min(0).max(100).optional(),
    /** Submit what lands in `source`, once complete (a folder that only holds finished downloads). */
    watch: z.boolean().optional(),
  })
  .superRefine((library, context) => {
    const problem = (message: string): void => {
      context.addIssue({ code: 'custom', message });
    };
    if ((library.type === undefined) === (library.into === undefined)) {
      problem('needs exactly one of "type" and "into"');
    } else if (
      library.into !== undefined &&
      library.into.movie === undefined &&
      library.into.series === undefined &&
      library.into.anime === undefined
    ) {
      problem('"into" needs a movie library, a series library or an anime library');
    } else if (
      library.into !== undefined &&
      (library.naming !== undefined || library.metadata !== undefined)
    ) {
      problem(
        'an arrival folder ("into") takes the naming and metadata of its destination: remove "naming" and "metadata"',
      );
    } else if (library.type !== undefined && library.mode !== undefined) {
      problem('a library with a "type" is organized in place: remove "mode"');
    } else if (library.into !== undefined && library.names !== undefined) {
      problem('an arrival folder ("into") takes the names of its destination: remove "names"');
    } else if (library.names !== undefined) {
      const found = namingProblem(library.names);
      if (found) {
        problem(`names: ${found.code} ${JSON.stringify(found.params ?? {})}`);
      }
    }
  });

const configSchema = z
  .strictObject({
    /** One key per metadata service, so a second provider adds a key here, not a new setting. */
    apiKey: z
      .strictObject({
        tmdb: z.string().min(1).optional(),
        /** Plex admin token, to refresh a library after a transfer. */
        plex: z.string().min(1).optional(),
        jellyfin: z.string().min(1).optional(),
      })
      .optional(),
    /** Language of the tool itself. */
    locale: z.enum(['en', 'fr']).optional(),
    /** Language of the titles fetched from TMDB, e.g. `fr` or `en-US`. */
    metadataLanguage: z.string().min(2).optional(),
    /** Whether the folder names carry the `{tmdb-<id>}` tag (default `with-id`). */
    naming: namingSchema.optional(),
    /** Whether NFO files and images are written beside the videos (default `none`). */
    metadata: metadataSchema.optional(),
    mode: z.enum(['copy', 'hardlink', 'move']).optional(),
    threshold: z.number().min(0).max(100).optional(),
    /**
     * Read a video's picture size with ffprobe when its name says none and another file of the
     * same work is in the way (default on). Off, the size is given by hand.
     */
    detectPictureSize: z.boolean().optional(),
    /**
     * Server: let a custom image address (`POST` of a new poster, background or logo) point to the
     * local network, a NAS for instance. Off by default: the server downloads what it is given.
     */
    allowLocalImageUrls: z.boolean().optional(),
    /**
     * Server: download IMDb's public ratings dataset (non-commercial use) and write the rating in
     * the NFO. Off by default: nothing is fetched unless the owner asks for it.
     */
    imdbRatings: z.boolean().optional(),
    /** Server: who is told what happened, and which media servers are asked to look again. */
    notify: z
      .strictObject({
        webhooks: z.array(webhookSchema).optional(),
        plex: mediaServerSchema.extend({ section: z.number().int().min(1).optional() }).optional(),
        jellyfin: mediaServerSchema.optional(),
        /**
         * The address the UI is opened at (`https://organizer.example`): the links a notification
         * carries (a button to the files to review) start with it. None, no link.
         */
        publicUrl: httpUrl.optional(),
      })
      .optional(),
    /** Server: submit what lands in these folders, once complete. */
    watch: watchSchema.optional(),
    /** Server: days after which a finished job, all its files settled, is forgotten. 0 keeps all. */
    retentionDays: z.number().int().min(0).optional(),
    /** Server: how many backups of the database the Maintenance tab keeps (default 3). */
    backupKeep: z.number().int().min(1).optional(),
    /** Server: days after which "Empty replaced/" forgets a file set aside (default 30, 0 = all). */
    replacedRetentionDays: z.number().int().min(0).optional(),
    /** Server: libraries (organized in place) and arrival folders, see `librarySchema`. */
    libraries: z.array(librarySchema).optional(),
  })
  .superRefine(({ libraries = [] }, context) => {
    const problem = (index: number, message: string): void => {
      context.addIssue({ code: 'custom', path: ['libraries', index], message });
    };
    const byId = new Map(libraries.map((library) => [library.id, library]));
    if (byId.size !== libraries.length) {
      problem(0, 'library ids must be unique');
    }
    libraries.forEach((library, index) => {
      for (const kind of ['movie', 'series'] as const) {
        const target = library.into?.[kind];
        if (target !== undefined && byId.get(target)?.type !== kind) {
          problem(index, `"into.${kind}" must be the id of a library of type "${kind}"`);
        }
      }
      const anime = library.into?.anime;
      if (anime !== undefined && byId.get(anime)?.type === undefined) {
        problem(index, '"into.anime" must be the id of a library with a type');
      }
    });
  });

export type Config = z.infer<typeof configSchema>;
export type WatchConfig = NonNullable<Config['watch']>;
export type LibraryConfig = NonNullable<Config['libraries']>[number];
export type NotifyConfig = NonNullable<Config['notify']>;

export const DATABASE_FILE = 'kinoshelf.sqlite';
export const CONFIG_FILE = 'config.yaml';

/**
 * Creates the config directory if needed and checks that it can be written to. Without this,
 * SQLite reports a bare "unable to open database file", which is all a container shows when
 * its volume belongs to another user than the one the image runs as.
 */
export async function ensureConfigDirectory(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true });
    await access(dir, constants.W_OK | constants.X_OK);
  } catch {
    throw new KinoshelfError('config.dir-not-writable', {
      path: dir,
      uid: process.getuid?.() ?? 'unknown',
    });
  }
}

/** `--config-dir`, then `KINOSHELF_CONFIG_DIR`, then `$XDG_CONFIG_HOME/kinoshelf`. */
export function configDirectory(
  flag: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string {
  return (
    flag ??
    env.KINOSHELF_CONFIG_DIR ??
    join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'kinoshelf')
  );
}

function validate(raw: unknown, path: string): Config {
  const result = configSchema.safeParse(raw ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new KinoshelfError('config.invalid', {
      path,
      detail: `${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
    });
  }
  return result.data;
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return undefined;
    }
    if (errnoCode(error) === 'EACCES') {
      throw new KinoshelfError('fs.permission-denied', { path });
    }
    throw error;
  }
}

function parseText(text: string, path: string): Document {
  const document = parseDocument(text);
  const [problem] = document.errors;
  if (problem) {
    throw new KinoshelfError('config.invalid', { path, detail: problem.message });
  }
  return document;
}

/** Reads `config.yaml` from the config directory; a missing file means no configuration. */
export async function loadConfig(directory: string): Promise<Config> {
  const path = join(directory, CONFIG_FILE);
  const text = await readText(path);
  if (text === undefined) {
    return {};
  }
  return validate(parseText(text, path).toJS(), path);
}

/** One change to `config.yaml`: set the value at `path`, or remove it when `value` is undefined. */
export interface ConfigEdit {
  readonly path: readonly string[];
  readonly value?: unknown;
}

/** A map left empty by a removal is dropped with it, so `apiKey: {}` never lingers. */
function pruneEmptyParents(document: Document, path: readonly string[]): void {
  for (let depth = path.length - 1; depth > 0; depth--) {
    const parent = path.slice(0, depth);
    const node = document.getIn(parent, true);
    if (isMap(node) && node.items.length === 0) {
      document.deleteIn(parent);
    } else {
      return;
    }
  }
}

/**
 * Applies edits to `config.yaml` and returns the resulting configuration. The file is edited as a
 * document, so the comments and the order a person wrote survive. The result is validated before
 * anything is written, and written through a temporary file then `rename`: a crash or an invalid
 * edit never leaves a half-written or broken file, which the server could not start from.
 * The file holds secrets, so a new one is created readable by its owner only.
 */
export async function editConfig(directory: string, edits: readonly ConfigEdit[]): Promise<Config> {
  const path = join(directory, CONFIG_FILE);
  const text = await readText(path);
  const document = parseText(text ?? '', path);
  if (isScalar(document.contents) && document.contents.value === null) {
    // `---`, `null` or `~` alone read as no configuration (as `validate` does), but `setIn` only
    // writes into a map: start from an empty document instead of failing.
    document.contents = null;
  } else if (document.contents !== null && !isCollection(document.contents)) {
    throw new KinoshelfError('config.invalid', {
      path,
      detail: 'the file is not a map of settings',
    });
  }
  for (const edit of edits) {
    if (edit.value === undefined) {
      // Nothing to remove from a file that does not exist yet (or lacks the key): a form unsets
      // every field it leaves blank, and `deleteIn` throws on an empty document.
      if (document.hasIn(edit.path)) {
        document.deleteIn(edit.path);
        pruneEmptyParents(document, edit.path);
      }
    } else {
      document.setIn(edit.path, edit.value);
    }
  }
  const config = validate(document.toJS(), path);

  const mode = text === undefined ? 0o600 : (await stat(path)).mode & 0o777;
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, document.toString(), { mode });
  await rename(temporary, path);
  return config;
}
