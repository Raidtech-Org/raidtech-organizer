import { describe, expect, it } from 'vitest';
import { ANIMATION_GENRE_ID, isAnime } from '../src/index.js';

const work = (traits: { genreIds?: number[]; originalLanguage?: string; tags?: string[] }) => ({
  tags: [],
  ...traits,
});

describe('isAnime', () => {
  it('takes a Japanese animation (Spirited Away)', () => {
    expect(isAnime(work({ genreIds: [ANIMATION_GENRE_ID, 10751], originalLanguage: 'ja' }))).toBe(
      true,
    );
  });

  it('takes a work TMDB tags as anime, whatever its genres say (Frieren)', () => {
    expect(isAnime(work({ genreIds: [10759], originalLanguage: 'ja', tags: ['Anime'] }))).toBe(
      true,
    );
    expect(isAnime(work({ tags: ['based on manga', ' anime '] }))).toBe(true);
  });

  it('leaves an animation that is not Japanese, untagged (Toy Story)', () => {
    expect(isAnime(work({ genreIds: [ANIMATION_GENRE_ID], originalLanguage: 'en' }))).toBe(false);
  });

  it('leaves a Japanese work that is not animated (Shōgun)', () => {
    expect(isAnime(work({ genreIds: [18], originalLanguage: 'ja' }))).toBe(false);
  });

  it('decides nothing from what the provider did not say', () => {
    expect(isAnime(work({}))).toBe(false);
    // A keyword that only contains the word is another keyword.
    expect(isAnime(work({ tags: ['anime-inspired'] }))).toBe(false);
  });
});
