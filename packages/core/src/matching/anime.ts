import type { Details } from '../types/details.js';

/** TMDB's id of the Animation genre, for movies and series alike. */
export const ANIMATION_GENRE_ID = 16;

/** What the anime rule reads of a work's details. */
export type AnimeTraits = Pick<Details, 'genreIds' | 'originalLanguage' | 'tags'>;

/**
 * Whether a work goes to the anime library of an arrival folder (`into.anime`): a Japanese
 * animation, or a work the provider's keywords call `anime` (which also catches what TMDB files
 * under another genre, `Action & Adventure` for many shows). Nothing the provider left unsaid
 * counts, so a work with no details stays where its kind sends it.
 */
export function isAnime(work: AnimeTraits): boolean {
  const japaneseAnimation =
    work.genreIds?.includes(ANIMATION_GENRE_ID) === true && work.originalLanguage === 'ja';
  const tagged = work.tags.some((tag) => tag.trim().toLowerCase() === 'anime');
  return japaneseAnimation || tagged;
}
