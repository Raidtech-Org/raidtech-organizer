/** Metadata provider name, e.g. `tmdb`. */
export type ProviderName = string;

/** Identifier of a work at a provider. */
export interface ExternalId {
  readonly provider: ProviderName;
  readonly id: number;
}

/** What the parser believes it recognized. `unknown`: neither an episode nor a movie. */
export type ParsedKind = 'movie' | 'episode' | 'unknown';

/**
 * Result of parsing a file path, independent of the parser implementation.
 * Missing fields could not be deduced (neither from the file name nor from parent folders).
 */
export interface ParsedMedia {
  /** Path as given to the parser. */
  readonly path: string;
  readonly kind: ParsedKind;
  readonly title?: string;
  /**
   * For a work named `Title - Subtitle (Year)`: the part after the dash. TMDB writes the whole
   * as one title (`Thor : Le Monde des ténèbres`, `Dune: Prophecy`), so the matcher compares
   * both readings.
   */
  readonly subtitle?: string;
  /**
   * A title written in two languages with a dash and no spaces around it
   * (`Anatomy.Of.A.Fall-Anatomie.d.une.chute`): each half, as another reading of the title, since
   * TMDB knows the work under one language or the other, never under both at once.
   */
  readonly otherTitles?: readonly string[];
  readonly year?: number;
  /**
   * A movie that is one installment of several (`Kill.Bill.Vol.2`, `Deathly.Hallows.Part.2`): its
   * number, which tells them apart when the rest of the title is the same. Only when guessit set
   * it aside; `Dune.Part.Two` keeps it in the title, where title similarity already sees it.
   */
  readonly volume?: number;
  /** Season number (series). */
  readonly season?: number;
  /** Episode numbers; several values for a double episode. Empty for a movie. */
  readonly episodes: readonly number[];
  readonly episodeTitle?: string;
  /**
   * The name says the file is a special (`OAV`, `OVA`, `OAD`) and gives no season and episode. The
   * other fields are read as if it said nothing; `analyze` looks for the episode it is among the
   * provider's season 0, and the reading becomes that episode's when it finds one.
   */
  readonly special?: {
    /** The show's title, without the label. */
    readonly title: string;
    /** The season its folder or its name mentions: the one it was released with. */
    readonly season?: number;
    /** `OAV 2`: which one of several. Not the provider's number. */
    readonly number?: number;
  };
  /** Extension without the dot, lowercase (e.g. `mkv`). */
  readonly extension?: string;
  /**
   * Ids already present in the names (e.g. `{tmdb-438631}`, `[tmdbid-438631]`), typically
   * because the file was named by a previous run. A strong hint for the matcher.
   */
  readonly knownIds?: readonly ExternalId[];
  /**
   * IMDb ids found in the names (`{imdb-tt0133093}`, `[imdbid-tt0133093]`). Not a `knownIds` entry:
   * the matcher first asks the provider which work each one designates, and only that answer is
   * a hint.
   */
  readonly imdbIds?: readonly string[];
  /**
   * Country named in the file name (`The.Office.US`), ISO 3166-1 alpha-2 (`UK` becomes `GB`).
   * Tells apart same-titled works made in different countries.
   */
  readonly country?: string;
  readonly releaseGroup?: string;
  readonly languages?: readonly string[];
  /**
   * Picture size as guessit names it (`2160p`, `1080p`, `720p`, `1080i`; `4K` already reads
   * `2160p`). With `source` and `releaseGroup`, it tells apart two files of the same movie.
   */
  readonly screenSize?: string;
  /** Where the picture comes from, as guessit names it (`Blu-ray`, `Ultra HD Blu-ray`, `Web`, `HDTV`). */
  readonly source?: string;
}
