import { extname } from 'node:path';
import { GuessItException, guessit, type GuessItResult, type GuessitLanguage } from 'guessit-js';
import type { ExternalId, ParsedKind, ParsedMedia } from '../types/media.js';
import type { Parser } from '../types/parser.js';

export interface GuessitParserOptions {
  /**
   * How many trailing path segments are given to guessit (file name included). Three covers
   * `Show/Season 2/episode.mkv`; more would let a library root such as `TV Shows` leak into
   * the title.
   */
  readonly contextDepth?: number;
}

// Ids and editions embedded in names by Plex (`{tmdb-1}`, `{edition-X}`) and Jellyfin
// (`[tmdbid-1]`). guessit would read them as titles, so they are removed before parsing. `tmdbtvid`
// and `tmdbmovieid` are spellings people write in their own names (a custom layout): not documented
// by any player, but read back so that such a name never turns into a release group.
const TAG = /\s*[{[](?:tmdb(?:tv|movie)?|tvdb|imdb)(?:id)?-[^}\]]*[}\]]|\s*\{edition-[^}]*\}/gi;
const TMDB_TAG = /[{[]tmdb(?:tv|movie)?(?:id)?-(\d+)[}\]]/i;
const IMDB_TAG = /[{[]imdb(?:id)?-(tt\d{7,10})[}\]]/i;

const toList = <T>(value: T | readonly T[] | undefined): readonly T[] =>
  value === undefined ? [] : Array.isArray(value) ? (value as readonly T[]) : [value as T];

function languageCode(language: string | GuessitLanguage): string | undefined {
  return typeof language === 'string'
    ? language
    : (language.alpha2 ?? language.alpha3 ?? language.name);
}

// guessit-js types most fields as scalars but returns arrays when it finds conflicting
// candidates (a folder name it half-reads as a title next to the file's own title). Anything
// that is not the expected type is treated as absent rather than trusted.
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
/** Season and episode numbers: a conflicting reading may hand back text or a fraction, which is no number of ours. */
const numbers = (value: unknown): readonly number[] =>
  toList(value).flatMap((entry) => {
    const found = count(entry);
    return found !== undefined && Number.isInteger(found) ? [found] : [];
  });
// An explicit marker that a number is a season/episode: `S02E05`, `2x05`, `Season 2`, `Épisode 5`.
const EPISODE_MARKER =
  /s\d+\s*[-.]?\s*e\d+|\b\d{1,2}x\d{2,3}\b|saison|season|[ée]pisode|\bep?\s?\d/i;
// `OAV`, `OVA2`, `OAD.01`, in capitals and after the title: `ova` may be a word of one. The digits
// are those of a number, not of a picture size (`OAV.1080p`).
const SPECIAL =
  /(?<=\S[\s._()[\]-]+)(?:OAV|OVA|OAD)s?(?![A-Za-z])(?:[\s._-]*(\d{1,2})(?![\dA-Za-z]))?/;
/** `S02E05`, `2x05`: the name already says which episode, whatever else it calls it. */
const NUMBERED = /s\d+\s*[-.]?\s*e\d+|\b\d{1,2}x\d{2,3}\b/i;

/** See `ParsedMedia.special`. */
function specialOf(
  base: string,
  title: string | undefined,
  season: number | undefined,
): ParsedMedia['special'] {
  const label = SPECIAL.exec(base);
  if (label === null || title === undefined || NUMBERED.test(base)) {
    return undefined;
  }
  const show = title.replace(/[\s-]+(?:OAV|OVA|OAD)s?$/i, '').trim();
  const number = label[1] === undefined ? undefined : Number(label[1]);
  return show === ''
    ? undefined
    : {
        title: show,
        ...(season !== undefined && season > 0 && season < 1900 && { season }),
        ...(number !== undefined && { number }),
      };
}

/**
 * `A B-C D`: a dash glued to both sides, with at least two words each. `Spider-Man` and
 * `X-Men Days Of Future Past` have a word on one side, and are one title.
 */
function otherTitlesOf(title: string): readonly string[] {
  for (let at = title.indexOf('-'); at !== -1; at = title.indexOf('-', at + 1)) {
    const [left, right] = [title.slice(0, at), title.slice(at + 1)];
    if (
      /\S$/.test(left) &&
      /^\S/.test(right) &&
      [left, right].every((half) => /\S\s+\S/.test(half.trim()))
    ) {
      return [left.trim(), right.trim()];
    }
  }
  return [];
}

// guessit already folds `UK` into `GB`; only a plain two-letter code is trusted.
const countryOf = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : undefined;

/**
 * `Show - S01E05 - Au nom de la mère`: guessit reads the French word opening the episode's title as
 * the country AU, then the series is penalized for not being Australian. A country tag follows the
 * show's name (`The.Office.US.S01E01`), or is written in capitals after the marker; a capitalized
 * word followed by others, after the marker, is a word of the title.
 */
function inEpisodeTitle(base: string, country: unknown): boolean {
  const marker = /s\d+\s*[-.]?\s*e\d+|\b\d{1,2}x\d{2,3}\b/i.exec(base);
  if (marker === null || typeof country !== 'string') {
    return false;
  }
  const word = new RegExp(`^[\\s._-]*([A-Za-z]{2})[\\s._-]+\\p{L}`, 'u').exec(
    base.slice(marker.index + marker[0].length),
  )?.[1];
  return (
    word !== undefined &&
    word !== word.toUpperCase() &&
    word.toUpperCase() === country.toUpperCase()
  );
}

/** {@link Parser} backed by guessit-js, which already understands parent-folder context. */
export class GuessitParser implements Parser {
  private readonly contextDepth: number;

  constructor(options: GuessitParserOptions = {}) {
    this.contextDepth = options.contextDepth ?? 3;
  }

  /** `undefined` when guessit gives up on the input. */
  private guess(
    segments: readonly string[],
    options?: { type: 'movie' },
  ): GuessItResult | undefined {
    try {
      return guessit(segments.map((segment) => segment.replace(TAG, '')).join('/'), options);
    } catch (error) {
      if (error instanceof GuessItException) {
        return undefined;
      }
      throw error;
    }
  }

  parse(path: string): ParsedMedia {
    const segments = path.split(/[\\/]+/).filter(Boolean);
    const context = segments.slice(-this.contextDepth);

    const knownIds: ExternalId[] = [];
    for (const segment of context) {
      const id = TMDB_TAG.exec(segment)?.[1];
      if (id !== undefined && !knownIds.some((known) => known.id === Number(id))) {
        knownIds.push({ provider: 'tmdb', id: Number(id) });
      }
    }

    const imdbIds: string[] = [];
    for (const segment of context) {
      const id = IMDB_TAG.exec(segment)?.[1]?.toLowerCase();
      if (id !== undefined && !imdbIds.includes(id)) {
        imdbIds.push(id);
      }
    }

    let guess = this.guess(context);
    // Conflicting titles usually come from a folder name: the file name alone is then the
    // better witness (`Dune.mkv` in a folder called `Xy-G0wEL`).
    if (guess && text(guess.title) === undefined && context.length > 1) {
      guess = this.guess(context.slice(-1)) ?? guess;
    }
    if (!guess) {
      return { path, kind: 'unknown', episodes: [] };
    }

    // With a folder in the way guessit may take the folder for the title and push the file's
    // own leading words into `episode_title` (`Lego Ninjago/Saison 11/new/Ninjago_S12E02.mkv`
    // reads as "new"). The file name alone then names the show better, but only its title is
    // borrowed: the year and the rest still come from the folder (`Fondation (2021)/Foundation.S01E01`).
    const fileName = context.slice(-1);
    if (context.length > 1) {
      const alone = this.guess(fileName);
      const aloneTitle = text(alone?.title);
      const contextTitle = text(guess.title);
      if (aloneTitle !== undefined && contextTitle !== aloneTitle) {
        const flat = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
        const [file, folder, base] = [
          flat(aloneTitle),
          flat(contextTitle ?? ''),
          flat(fileName[0] ?? ''),
        ];
        const pushedAside = toList(guess.episode_title).map((t) => text(t)?.toLowerCase());
        // The file must *start* with that title (`Ninjago_S12E02…`; in `05 - Breakage` the same
        // words are the episode's title), and the two titles must not be one inside the other:
        // `Bref` for the folder and `Bref 2` for the file are the same show, season 2.
        const unrelated = !file.startsWith(folder) && !folder.startsWith(file);
        if (pushedAside.includes(aloneTitle.toLowerCase()) && base.startsWith(file) && unrelated) {
          guess = { ...guess, title: aloneTitle };
        }
      }
    }

    // A number with no marker that reassembles from season and episode (`2049` = S20E49, `116` =
    // S01E16) is not necessarily an episode. A year-like one is part of a title (`Blade Runner
    // 2049`), so the file is a movie. Any other could equally be an absolute episode number
    // (`Dragon Ball 116`), which cannot be told from S01E16: the type is left unknown.
    const base = fileName[0] ?? '';
    const [seasonList, episodeList] = [numbers(guess.season), numbers(guess.episode)];
    let numbersAreAmbiguous = false;
    // A "season" between 1900 and 2099 is a year (`Mulan 2 (...) (2004)` reads as S2004E02).
    const seasonIsYear =
      guess.type === 'episode' &&
      seasonList.length === 1 &&
      (seasonList[0] ?? 0) >= 1900 &&
      (seasonList[0] ?? 0) <= 2099;
    if (seasonIsYear) {
      if (EPISODE_MARKER.test(base)) {
        numbersAreAmbiguous = true;
      } else {
        guess = this.guess(context, { type: 'movie' }) ?? guess;
      }
    } else if (
      guess.type === 'episode' &&
      seasonList.length === 1 &&
      episodeList.length === 1 &&
      !EPISODE_MARKER.test(base)
    ) {
      const token = (seasonList[0] ?? 0) * 100 + (episodeList[0] ?? 0);
      if (base.includes(String(token))) {
        if (token >= 1900 && token <= 2099) {
          guess = this.guess(context, { type: 'movie' }) ?? guess;
        } else {
          numbersAreAmbiguous = true;
        }
      }
    }

    const seasons = numbers(guess.season);
    const episodes = [...new Set(numbers(guess.episode))].sort((a, b) => a - b);
    const season = seasons.length === 1 ? seasons[0] : undefined;
    const extension = extname(path).slice(1).toLowerCase();
    const languages = toList(guess.language).flatMap((l) => languageCode(l) ?? []);

    // Date-based and absolute-numbered episodes are out of scope for v1: they carry no
    // season/episode pair, so they stay `unknown` rather than being guessed at.
    const title = text(guess.title);
    const year = count(guess.year);
    const episodeTitle = text(guess.episode_title);
    const releaseGroup = text(guess.release_group);
    const screenSize = text(guess.screen_size);
    const source = text(guess.source);
    const country = inEpisodeTitle(base, guess.country) ? undefined : countryOf(guess.country);
    // `Title - Subtitle - Extended Edition` gives a list: the subtitle comes first, what follows
    // is an edition or another label, which does not belong to the title.
    const subtitle =
      toList(guess.alternative_title)
        .map(text)
        .find((t) => t !== undefined) ?? subtitleBeforeYear(base, episodeTitle, year);
    // guessit calls it a volume (`Vol.2`) or a part (`Part.2`); a title names it either way.
    const volume = count(guess.volume) ?? count(guess.part);
    const otherTitles = title === undefined ? [] : otherTitlesOf(title);
    const special = specialOf(base, title, season);
    let kind: ParsedKind = 'unknown';
    if (title !== undefined && !numbersAreAmbiguous) {
      if (guess.type === 'movie') {
        kind = 'movie';
      } else if (guess.type === 'episode' && episodes.length > 0 && season !== undefined) {
        kind = 'episode';
      }
    }

    return {
      path,
      kind,
      episodes: kind === 'episode' ? episodes : [],
      ...(title !== undefined && { title }),
      ...(subtitle !== undefined && kind !== 'unknown' && { subtitle }),
      ...(otherTitles.length > 0 && { otherTitles }),
      ...(year !== undefined && { year }),
      ...(kind === 'movie' && volume !== undefined && { volume }),
      ...(kind === 'episode' && season !== undefined && { season }),
      ...(kind === 'episode' && episodeTitle !== undefined && { episodeTitle }),
      ...(special !== undefined && { special }),
      ...(extension && { extension }),
      ...(knownIds.length > 0 && { knownIds }),
      ...(imdbIds.length > 0 && { imdbIds }),
      ...(country !== undefined && { country }),
      ...(releaseGroup !== undefined && { releaseGroup }),
      ...(languages.length > 0 && { languages }),
      ...(kind !== 'unknown' && screenSize !== undefined && { screenSize }),
      ...(kind !== 'unknown' && source !== undefined && { source }),
    };
  }
}

/**
 * `Dune - Prophecy (2024) - s01e01`: guessit takes what follows the dash for the episode's title,
 * but it sits before the year, where an episode title never is: it is the show's own subtitle.
 */
function subtitleBeforeYear(
  base: string,
  episodeTitle: string | undefined,
  year: number | undefined,
): string | undefined {
  if (episodeTitle === undefined || year === undefined) {
    return undefined;
  }
  const at = base.indexOf(episodeTitle);
  const yearAt = base.indexOf(String(year));
  return at >= 0 && yearAt > at ? episodeTitle : undefined;
}
