import type { ParsedMedia } from '../types/media.js';
import type { EpisodeInfo, SeasonInfo } from '../types/provider.js';
import { titleSimilarity } from './title-similarity.js';

/** What the file itself says of a special whose name gives no number. */
export interface SpecialClues {
  /** The title written in the file (its container's tag). */
  readonly title?: string;
  readonly minutes?: number;
}

/** How alike the title in the file and the provider's must be to name one episode. */
const SAME_TITLE = 0.85;
/** The provider rounds a runtime to the minute, and a disc may add or drop a few credits. */
const MINUTES_OFF = 2;
const SHARE_OFF = 0.1;

const LABEL = /^\s*(?:OAV|OVA|OAD)s?\s*\d*[\s.:_-]*/i;

/** `OAV. The Beach (part of it)`: without its label, then without what the brackets add. */
function titlesIn(title: string): string[] {
  const bare = title.replace(LABEL, '').trim();
  return [...new Set([bare, bare.replace(/\s*\([^()]*\)\s*$/, '').trim()])].filter((t) => t !== '');
}

const firstAired = (season: SeasonInfo | null): string | undefined =>
  (season?.episodes ?? [])
    .flatMap(({ airDate }) => airDate ?? [])
    .sort()
    .at(0);

/**
 * The special (an episode of season 0) a file is, when the clues leave exactly one; `undefined`
 * otherwise, for a human to choose. The number after `OAV` is never read as the episode's: the
 * provider counts every special of a show together, shorts and recaps included.
 *
 * Either the title in the file names one, or the season its release names (`S02`: aired since that
 * season began and before the next one) and its length do. What the provider does not say (no date,
 * no runtime) rules nothing out, so such an episode keeps the others from being certain.
 */
export function pickSpecial(
  specials: readonly EpisodeInfo[],
  clues: SpecialClues,
  special: NonNullable<ParsedMedia['special']>,
  around: { readonly season: SeasonInfo | null; readonly next: SeasonInfo | null },
): EpisodeInfo | undefined {
  const titles = clues.title === undefined ? [] : titlesIn(clues.title);
  const named = specials.filter(({ title }) =>
    titles.some((t) => title !== undefined && titleSimilarity(t, title) >= SAME_TITLE),
  );
  if (named.length > 0) {
    return named.length === 1 ? named[0] : undefined;
  }

  const { minutes } = clues;
  const from = firstAired(around.season);
  // The second of several could be the only one the provider knows, and be another.
  if (minutes === undefined || from === undefined || (special.number ?? 1) > 1) {
    return undefined;
  }
  const until = firstAired(around.next);
  const off = Math.max(MINUTES_OFF, minutes * SHARE_OFF);
  const left = specials.filter(
    ({ airDate, runtime }) =>
      (airDate === undefined || (airDate >= from && (until === undefined || airDate < until))) &&
      (runtime === undefined || Math.abs(runtime - minutes) <= off),
  );
  const [only] = left;
  return left.length === 1 && only?.airDate !== undefined && only.runtime !== undefined
    ? only
    : undefined;
}
