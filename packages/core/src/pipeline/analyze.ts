import { throwIfCancelled } from '../errors.js';
import { Matcher } from '../matching/matcher.js';
import { candidateKey } from '../matching/score.js';
import type { MatchingConfig } from '../matching/config.js';
import { pickSpecial, type SpecialClues } from '../matching/special.js';
import { createPlan, type PlanInput, type PlannerOptions } from '../planning/planner.js';
import type { CollectionOverride } from '../collections.js';
import type { CollectionInfo } from '../types/details.js';
import type { MatchOutcome } from '../types/matching.js';
import type { ParsedMedia } from '../types/media.js';
import type { TransferMode } from '../types/operation.js';
import type { Parser } from '../types/parser.js';
import type { DestinationRoots, Plan, PlanItem } from '../types/plan.js';
import type { Profile } from '../types/profile.js';
import type { Candidate, MetadataProvider, SeasonInfo } from '../types/provider.js';
import type { DiscoveredFile } from './discover.js';
import { MetadataLoader } from './metadata.js';
import { clusterRelease, isTitledEpisode, sameSeries } from './release.js';

/**
 * - `compliant`: already where the profile wants it.
 * - `to-rename`: matched with confidence, ready to be organized.
 * - `conflict`: matched, but the plan holds it back (destination taken, name unbuildable…).
 * - `ambiguous`: candidates found, none convincing: needs a human.
 * - `unrecognized`: nothing to go on.
 */
/** How a planned item reads to a human: to rename, already as wanted, or blocked. */
export function classifyItem(item: PlanItem): Classification {
  return item.status === 'ready'
    ? 'to-rename'
    : item.status === 'in-place'
      ? 'compliant'
      : 'conflict';
}

export type Classification = 'compliant' | 'to-rename' | 'conflict' | 'ambiguous' | 'unrecognized';

export interface AnalysisEntry {
  readonly file: DiscoveredFile;
  /**
   * Which series of its release it belongs to: 0 for the one most episodes name, 1 and up for
   * the other series dropped in the same folder (matched among themselves, validated apart, and
   * still of that release). Always 0 for anything but a titled episode.
   */
  readonly cluster: number;
  readonly parsed: ParsedMedia;
  readonly outcome: MatchOutcome;
  readonly classification: Classification;
  /** The plan item, for matched files. */
  readonly item?: PlanItem;
  /** A matched movie's collection at the provider (see `LoadedMetadata.collection`). */
  readonly collection?: CollectionInfo | null;
}

export interface Analysis {
  readonly entries: readonly AnalysisEntry[];
  readonly plan: Plan;
}

export interface AnalyzeOptions {
  readonly parser: Parser;
  readonly provider: MetadataProvider;
  readonly profile: Profile;
  readonly destinationRoot: DestinationRoots;
  readonly mode: TransferMode;
  readonly matching?: Partial<MatchingConfig>;
  /**
   * A work a human chose for these files (correcting a match after the fact): it is the match of
   * every file of its kind, with no search. A file of the other kind (an episode for a movie) is
   * matched as usual.
   */
  readonly forced?: Candidate;
  /**
   * The work a human validated earlier for the file at this path, if any: that file takes it, as
   * it takes `forced`. Without it, a later scan of a library whose names carry no TMDB id weighs the
   * name alone again, and a work the name does not settle comes back to be validated after every
   * scan. A unit whose every file was validated for one work skips the search; `forced` still wins.
   */
  readonly remembered?: (path: string) => Candidate | undefined;
  /** The episode a human chose for the file at this path: it wins over what the name says. */
  readonly rememberedEpisode?: (path: string) => EpisodeChoice | undefined;
  /**
   * Reads what a file says of itself (its title, its length), asked only for a special whose name
   * gives no number. Without it such a file waits for a human.
   */
  readonly cluesOf?: (path: string) => Promise<SpecialClues | undefined>;
  readonly sidecarExtensions?: readonly string[];
  /**
   * What the owner decided about the collection of a matched movie, if anything. Read when the
   * NFO is written, so a refresh of the provider's record never overwrites it.
   */
  readonly collectionOverride?: (candidate: Candidate) => CollectionOverride | undefined;
  /** Reads a picture size from a file, for a name that says none (see `PlannerOptions.sizeOf`). */
  readonly sizeOf?: (path: string) => Promise<string | undefined>;
  /** Reads the streams of a file for a name that uses them (see `PlannerOptions.traitsOf`). */
  readonly traitsOf?: PlannerOptions['traitsOf'];
  /** Whether a file is one Kinoshelf wrote and left alone (see `PlannerOptions.madeByUs`). */
  readonly madeByUs?: (path: string) => Promise<boolean>;
  /** Files matched at the same time (each may issue several provider requests). */
  readonly concurrency?: number;
  /** One more file matched; `file` is the one that just was. */
  readonly onProgress?: (done: number, total: number, file: DiscoveredFile) => void;
  /** One more file's name read by the parser (synchronous work: thousands of files take a while). */
  readonly onParsing?: (done: number, total: number) => void;
  /** Every name is read and the files grouped: matching against the provider begins. */
  readonly onMatching?: () => void;
  /** Every file is matched: the details of the works are fetched and the plan is built. */
  readonly onPlanning?: () => void;
  /** Aborted by a caller that gave up: the analysis stops with `task.cancelled`, nothing is kept. */
  readonly signal?: AbortSignal;
}

/** Longest stretch of synchronous parsing before other work (requests, timers) may run. */
const PARSE_SLICE_MS = 20;

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Runs `task` over `items` with bounded concurrency, keeping the results in order. */
async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      throwIfCancelled(signal);
      const index = next++;
      results[index] = await task(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** The series of a release, as groups of indexes into the analyzed files; the main one first. */
function clustersOf(members: readonly number[], parsedFiles: readonly ParsedMedia[]): number[][] {
  return clusterRelease(members.map((index) => parsedFiles[index] as ParsedMedia)).map((cluster) =>
    cluster.map((position) => members[position] as number),
  );
}

/** Episodes grouped by release; everything else (movies, loose files) is left out. */
function episodeReleases(
  files: readonly DiscoveredFile[],
  parsedFiles: readonly ParsedMedia[],
): number[][] {
  const groups = new Map<string, number[]>();
  files.forEach((file, index) => {
    if (isTitledEpisode(parsedFiles[index] as ParsedMedia)) {
      const group = groups.get(file.release) ?? [];
      group.push(index);
      groups.set(file.release, group);
    }
  });
  return [...groups.values()];
}

/**
 * What is matched together: the files of a release that name one series are one unit (one search,
 * one choice), every other file is a unit of its own. `clusterOf` numbers the series of a release,
 * 0 for the main one.
 */
function matchingUnits(
  files: readonly DiscoveredFile[],
  parsedFiles: readonly ParsedMedia[],
): { units: number[][]; clusterOf: Map<number, number> } {
  const clusterOf = new Map<number, number>();
  const units: number[][] = [];
  for (const members of episodeReleases(files, parsedFiles)) {
    clustersOf(members, parsedFiles).forEach((cluster, number) => {
      units.push(cluster);
      cluster.forEach((index) => clusterOf.set(index, number));
    });
  }
  files.forEach((_file, index) => {
    if (!clusterOf.has(index)) {
      units.push([index]);
    }
  });
  return { units, clusterOf };
}

/** A season and episode chosen by hand. */
export interface EpisodeChoice {
  readonly season: number;
  readonly episode: number;
}

/** The reading of a file whose episode was chosen, by a human or among the specials. */
export const asEpisode = (parsed: ParsedMedia, { season, episode }: EpisodeChoice): ParsedMedia => {
  // What was read as the title of an episode, or as a film's volume, belongs to the former reading.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { episodeTitle: _title, volume: _volume, ...rest } = parsed;
  return {
    ...rest,
    kind: 'episode',
    season,
    episodes: [episode],
    ...(parsed.special && { title: parsed.special.title }),
  };
};

/** A series is chosen for episodes, a movie for movies. */
const fits = (candidate: Candidate, parsed: ParsedMedia): boolean =>
  parsed.kind === (candidate.kind === 'series' ? 'episode' : 'movie');

/** The work every file of `unit` was validated for, when they all were, for one work that fits them. */
function recalledFor(
  unit: readonly number[],
  files: readonly DiscoveredFile[],
  parsedFiles: readonly ParsedMedia[],
  remembered: AnalyzeOptions['remembered'],
): Candidate | undefined {
  if (remembered === undefined) {
    return undefined;
  }
  const picks = unit.map((index) => remembered((files[index] as DiscoveredFile).path));
  const [first] = picks;
  if (first === undefined) {
    return undefined;
  }
  const key = candidateKey(first);
  const agree = picks.every((pick) => pick !== undefined && candidateKey(pick) === key);
  return agree && unit.every((index) => fits(first, parsedFiles[index] as ParsedMedia))
    ? first
    : undefined;
}

/** The outcome of a choice made by hand: as sure as a match can be. */
const chosen = (candidate: Candidate): MatchOutcome => ({
  status: 'matched',
  best: {
    candidate,
    score: 100,
    breakdown: {
      title: 0,
      year: 0,
      kind: 0,
      episodeExists: 0,
      margin: 0,
      country: 0,
      volume: 0,
      knownId: 0,
    },
  },
  others: [],
});

/**
 * The specials whose name gives no number (`Show.OAV.mkv`), once everything else is matched: the
 * series is the one of the release's episodes when they share a title, else the likeliest of a
 * search, and the episode the one `pickSpecial` is sure of. A file it is not sure of, or one its
 * name already settled (a special TMDB lists as a movie), stays as it was matched.
 */
async function matchSpecials(
  files: readonly DiscoveredFile[],
  parsedFiles: ParsedMedia[],
  outcomes: MatchOutcome[],
  clusterOf: Map<number, number>,
  matcher: Matcher,
  options: AnalyzeOptions,
): Promise<void> {
  const { cluesOf, forced, provider } = options;
  if (cluesOf === undefined) {
    return;
  }
  const language = options.matching?.language;
  for (const [index, file] of files.entries()) {
    const read = parsedFiles[index] as ParsedMedia;
    const { special } = read;
    if (special === undefined || read.kind === 'episode' || outcomes[index]?.status === 'matched') {
      continue;
    }
    throwIfCancelled(options.signal);
    // Alone, `Show.OAV.mkv` reads as a movie and only movies were searched, with none convincing:
    // its series is offered too.
    const parsed: ParsedMedia = { ...read, kind: 'unknown', title: special.title };
    if (read.kind === 'movie') {
      const open = await matcher.match(parsed);
      if (open.status === 'ambiguous') {
        parsedFiles[index] = parsed;
        outcomes[index] = open;
      }
    }
    const mate = files.findIndex((other, at) => {
      const reading = parsedFiles[at] as ParsedMedia;
      return (
        other.release === file.release &&
        outcomes[at]?.status === 'matched' &&
        isTitledEpisode(reading) &&
        sameSeries(reading, { ...parsed, title: special.title })
      );
    });
    const mateOutcome = outcomes[mate];
    const settled =
      forced?.kind === 'series'
        ? forced
        : mateOutcome?.status === 'matched'
          ? mateOutcome.best.candidate
          : undefined;
    const series = settled ?? (await matcher.likeliestSeries(special.title));
    if (series?.kind !== 'series') {
      continue;
    }
    const seasonOf = (season: number): Promise<SeasonInfo | null> =>
      provider.getSeason(series.id, season, language);
    const specials = await seasonOf(0);
    const clues = specials ? await cluesOf(file.path) : undefined;
    if (!specials || !clues) {
      continue;
    }
    const [season, next] =
      special.season === undefined
        ? [null, null]
        : await Promise.all([seasonOf(special.season), seasonOf(special.season + 1)]);
    const episode = pickSpecial(specials.episodes, clues, special, { season, next });
    if (!episode) {
      continue;
    }
    const reading = asEpisode(parsed, { season: 0, episode: episode.episode });
    const outcome = settled ? chosen(settled) : await matcher.match(reading);
    // Under the threshold the file waits for a human, with the episode already found. Only when that
    // series leads: the episode was found in its list, not in another's.
    const lead =
      outcome.status === 'matched'
        ? outcome.best
        : outcome.status === 'ambiguous'
          ? outcome.candidates[0]
          : undefined;
    if (lead && candidateKey(lead.candidate) === candidateKey(series)) {
      parsedFiles[index] = reading;
      outcomes[index] = outcome;
      const mates = files.flatMap((other, at) =>
        at !== index && other.release === file.release ? (clusterOf.get(at) ?? []) : [],
      );
      const joins = mate === -1 ? undefined : clusterOf.get(mate);
      clusterOf.set(index, joins ?? (mates.length === 0 ? 0 : Math.max(...mates) + 1));
    }
  }
}

/**
 * parse → match → plan, for a set of files. Reads the disk and the provider, writes nothing.
 * Provider failures (bad key, network) abort the analysis; what was fetched stays cached by
 * the provider, so a retry resumes cheaply.
 */
export async function analyze(
  files: readonly DiscoveredFile[],
  options: AnalyzeOptions,
): Promise<Analysis> {
  const matcher = new Matcher(options.provider, options.matching);
  let done = 0;

  // Same language as matching: the provider's own default when none is given.
  const loader = new MetadataLoader({
    provider: options.provider,
    profile: options.profile,
    ...(options.matching?.language !== undefined && { language: options.matching.language }),
  });
  const concurrency = options.concurrency ?? 4;

  // The parser reads context from the relative path; everything after that uses the absolute one.
  // Parsing is synchronous and a few milliseconds a file: a library of thousands would keep a
  // server from answering anything for the whole run, so the loop gets its turn between slices.
  const parsedFiles: ParsedMedia[] = [];
  let sliceStart = performance.now();
  for (const file of files) {
    throwIfCancelled(options.signal);
    const parsed = { ...options.parser.parse(file.parserPath), path: file.path };
    const picked = options.rememberedEpisode?.(file.path);
    parsedFiles.push(picked ? asEpisode(parsed, picked) : parsed);
    options.onParsing?.(parsedFiles.length, files.length);
    if (performance.now() - sliceStart > PARSE_SLICE_MS) {
      await yieldToEventLoop();
      sliceStart = performance.now();
    }
  }
  const { units, clusterOf } = matchingUnits(files, parsedFiles);
  options.onMatching?.();
  const outcomes = new Array<MatchOutcome>(files.length);
  await mapLimited(
    units,
    concurrency,
    async (unit) => {
      const { forced } = options;
      const settled =
        forced && unit.every((index) => fits(forced, parsedFiles[index] as ParsedMedia))
          ? forced
          : recalledFor(unit, files, parsedFiles, options.remembered);
      const flat = settled
        ? unit.map((): MatchOutcome => chosen(settled))
        : unit.length === 1
          ? [await matcher.match(parsedFiles[unit[0] as number] as ParsedMedia)]
          : await matcher.matchRelease(unit.map((index) => parsedFiles[index] as ParsedMedia));
      unit.forEach((index, position) => {
        // A file validated on its own inside a release matched as a whole (three episodes TMDB
        // lacks, among a whole show) keeps its choice, whatever the release decided for it.
        const own = settled
          ? undefined
          : options.remembered?.((files[index] as DiscoveredFile).path);
        outcomes[index] =
          own && fits(own, parsedFiles[index] as ParsedMedia)
            ? chosen(own)
            : (flat[position] as MatchOutcome);
        options.onProgress?.(++done, files.length, files[index] as DiscoveredFile);
      });
    },
    options.signal,
  );
  await matchSpecials(files, parsedFiles, outcomes, clusterOf, matcher, options);
  const matched = files.map((file, index) => ({
    file,
    cluster: clusterOf.get(index) ?? 0,
    parsed: parsedFiles[index] as ParsedMedia,
    outcome: outcomes[index] as MatchOutcome,
  }));

  // Everything is fetched before anything is planned: a provider failure aborts the analysis
  // instead of leaving a plan whose files lack their NFO.
  options.onPlanning?.();
  const picks: { parsed: ParsedMedia; candidate: Candidate }[] = [];
  for (const entry of matched) {
    if (entry.outcome.status === 'matched') {
      picks.push({ parsed: entry.parsed, candidate: entry.outcome.best.candidate });
    }
  }
  const collections: (CollectionInfo | null | undefined)[] = [];
  const inputs = await mapLimited(
    picks,
    concurrency,
    async (pick, index): Promise<PlanInput> => {
      const { collection, ...loaded } = await loader.forCandidate(pick.candidate, pick.parsed);
      collections[index] = collection;
      const override = options.collectionOverride?.(pick.candidate);
      return { ...pick, ...loaded, ...(override && { collectionOverride: override }) };
    },
    options.signal,
  );
  throwIfCancelled(options.signal);
  const plan = await createPlan(inputs, {
    profile: options.profile,
    destinationRoot: options.destinationRoot,
    mode: options.mode,
    ...(loader.needsMetadata && { imageUrl: options.provider.imageUrl.bind(options.provider) }),
    ...(options.sidecarExtensions && { sidecarExtensions: options.sidecarExtensions }),
    ...(options.sizeOf && { sizeOf: options.sizeOf }),
    ...(options.traitsOf && { traitsOf: options.traitsOf }),
    ...(options.madeByUs && { madeByUs: options.madeByUs }),
    // A work corrected by hand: what Kinoshelf wrote for the former one is written again.
    ...(options.forced && { replaces: true }),
  });

  // Plan items follow the order of `inputs`, i.e. of the matched entries.
  let cursor = 0;
  const entries = matched.map((entry): AnalysisEntry => {
    if (entry.outcome.status !== 'matched') {
      return {
        ...entry,
        classification: entry.outcome.status === 'ambiguous' ? 'ambiguous' : 'unrecognized',
      };
    }
    const collection = collections[cursor];
    const item = plan.items[cursor++];
    if (!item) {
      throw new Error('plan items out of step with matched files');
    }
    return {
      ...entry,
      classification: classifyItem(item),
      item,
      ...(collection && { collection }),
    };
  });

  return { entries, plan };
}
