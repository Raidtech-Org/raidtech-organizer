<script lang="ts">
  import { untrack } from 'svelte';
  import { api, ApiError } from '../lib/api.js';
  import { messageOf } from '../lib/errors.js';
  import { onTopics } from '../lib/events.svelte.js';
  import { validations } from '../lib/validations.svelte.js';
  import { t } from '../lib/i18n.svelte.js';
  import {
    asksEpisode,
    AUTOMATIC_LIBRARY,
    defaultLibrary,
    foundEpisode,
    hasNoLibrary,
    folderOf,
    libraryLinkOf,
    pickedLibrary,
    QUEUE_CHIP,
    STATUS_LABEL,
    releaseName,
    startPlanned,
    goesAsPlanned,
    statusOf,
    toMatchBody,
    validate,
    type Arrival,
    type Candidate,
    type ConflictBody,
    type EpisodeChoice,
    type PickableSeason,
    type Preview,
    type Settled,
  } from '../lib/arrivals.js';
  import { formatBytes } from '@kinoshelf/i18n';
  import { locale } from '../lib/i18n.svelte.js';
  import { PICTURE_SIZES, settleKey } from '../lib/library-items.js';
  import type { MessageKey } from '@kinoshelf/i18n';
  import CandidateList from './CandidateList.svelte';
  import Link from './Link.svelte';
  import Tip from './Tip.svelte';

  let {
    entry,
    siblings = 1,
    mates = [],
    ondone,
  }: {
    entry: Arrival;
    /** Files validated together with this one: its release's (1 for a movie or a lone episode). */
    siblings?: number;
    /** Those files themselves, this one included: what "Transfer" starts when it is ready. */
    mates?: readonly Arrival[];
    /**
     * The file left the list (transferred or set aside): what to tell the user, and which file it
     * was (its id and the key of its group), read when the click happened. The panel may show
     * another row by then, and the list may no longer hold this one: validating changes its state.
     */
    ondone: (message: string, settled: Settled) => void;
  } = $props();

  // The parent keys this component on the file, so what is read here once is right for its life.
  /* svelte-ignore state_referenced_locally */
  let selected = $state<Candidate | undefined>(entry.candidates[0]);
  let preview = $state<Preview | undefined>(undefined);
  let previewing = $state(false);
  let results = $state<readonly Candidate[] | undefined>(undefined);
  let searching = $state(false);
  /* svelte-ignore state_referenced_locally */
  let query = $state(entry.title ?? '');
  /* svelte-ignore state_referenced_locally */
  let year = $state(entry.year === null ? '' : String(entry.year));
  let kind = $state<'' | 'movie' | 'series'>('');
  let busy = $state(false);
  /* svelte-ignore state_referenced_locally */
  const automatic = entry.kind === null && hasNoLibrary(entry);
  /* svelte-ignore state_referenced_locally */
  let library = $state(automatic ? AUTOMATIC_LIBRARY : defaultLibrary(entry));
  /** `''`: automatic, from the name and then from the file. */
  let screenSize = $state('');
  let failure = $state<unknown>(undefined);
  let refused = $state<readonly ConflictBody[]>([]);

  /** Several panels of one entry share it: a validation in flight survives the panel. */
  const validating = $derived(validations.running(entry.id));
  const locked = $derived(busy || validating);
  const progress = $derived(validations.progressOf(entry.id));
  const shownFailure = $derived(failure ?? validations.failure(entry.id)?.error);
  const status = $derived(statusOf(entry));
  /** In "Already in the library": nothing to choose, only to set aside or to process anyway. */
  const present = $derived(entry.state === 'present');
  const duplicate = $derived(entry.duplicate);
  /** Why the library's file is in the way, in words: the reason of a version or of an exact copy. */
  const duplicateReason = $derived.by(() => {
    if (!duplicate) {
      return undefined;
    }
    if (duplicate.kind === 'same-file') {
      return t('web.queue.duplicate.same-file');
    }
    if (duplicate.kind === 'same-size') {
      return t('web.queue.duplicate.same-size', {
        size: duplicate.size === null ? '' : formatBytes(duplicate.size, locale.value),
      });
    }
    return t(`web.queue.duplicate.other-version.${entry.kind === 'series' ? 'series' : 'movie'}`, {
      library: duplicate.libraryName,
      file: duplicate.file,
      resolution: duplicate.resolution === null ? '' : `, ${duplicate.resolution}`,
    });
  });
  /** The files TMDB lacks, by season: a season it does not know at all is one line, not eighty. */
  const NAMED_FILES = 3;
  const unknownSeasons = $derived.by(() => {
    const seasons: { season: number | null; known: boolean; files: string[] }[] = [];
    for (const { file, season, seasonKnown } of entry.unknownEpisodes) {
      const found = seasons.find((group) => group.season === season);
      if (found) {
        found.files.push(file);
        found.known &&= seasonKnown;
      } else {
        seasons.push({ season, known: seasonKnown, files: [file] });
      }
    }
    return seasons;
  });
  const name = $derived(label(entry, siblings));
  /** Only a library other than the default one is a choice; the server knows the default. */
  const chosenLibrary = $derived(pickedLibrary(entry, library));
  const chosenSize = $derived(screenSize === '' ? undefined : screenSize);
  const conflicts = $derived(preview?.conflicts ?? []);

  /** The series whose episode is asked for: `undefined` when the name says it, or for a movie. */
  const episodeOf = $derived(
    asksEpisode(entry, selected) && entry.state !== 'present' ? selected?.id.id : undefined,
  );
  let seasons = $state<readonly PickableSeason[] | undefined>(undefined);
  let season = $state('');
  let episode = $state('');
  const seasonEpisodes = $derived(
    seasons?.find((group) => String(group.season) === season)?.episodes ?? [],
  );
  const chosenEpisode = $derived<EpisodeChoice | undefined>(
    episodeOf === undefined || season === '' || episode === ''
      ? undefined
      : { season: Number(season), episode: Number(episode) },
  );
  /** The one the analysis found is no new choice. */
  const sameEpisode = $derived.by(() => {
    const found = foundEpisode(entry, selected);
    return (
      episodeOf === undefined ||
      (found !== undefined &&
        found.season === chosenEpisode?.season &&
        found.episode === chosenEpisode.episode)
    );
  });

  const episodeLabel = (one: PickableSeason['episodes'][number]): string =>
    [
      `${String(one.episode)}.`,
      one.title,
      one.runtime === undefined
        ? undefined
        : t('web.queue.episode.minutes', { minutes: one.runtime }),
      one.airDate?.slice(0, 4),
    ]
      .filter((part) => part !== undefined)
      .join(' · ')
      .replace('. ·', '.');

  // The episodes of the series picked. An answer that comes after another choice is stale.
  let listing = 0;
  $effect(() => {
    const series = episodeOf;
    const ticket = ++listing;
    const found = untrack(() => foundEpisode(entry, selected));
    seasons = undefined;
    // A name that says a special is one: its season is the likeliest place to look.
    season = found ? String(found.season) : entry.special ? '0' : '';
    episode = found ? String(found.episode) : '';
    if (series === undefined) {
      return;
    }
    api
      .get<PickableSeason[]>(`/api/search/series/${String(series)}/episodes`)
      .then((answer) => {
        if (ticket !== listing) {
          return;
        }
        seasons = answer;
        if (!answer.some((group) => String(group.season) === season)) {
          season = '';
          episode = '';
        }
      })
      .catch((error: unknown) => {
        if (ticket === listing) {
          failure = error;
        }
      });
  });
  /**
   * A file matched with confidence goes as planned, unless another candidate, library or size is
   * picked: that is a new choice, which "Validate" matches again.
   */
  const asPlanned = $derived(
    goesAsPlanned(status === 'ready', selected, entry.candidates[0]) &&
      chosenLibrary === undefined &&
      chosenSize === undefined &&
      sameEpisode,
  );
  const canValidate = $derived(
    selected !== undefined &&
      !locked &&
      !previewing &&
      preview !== undefined &&
      library !== '' &&
      (episodeOf === undefined || chosenEpisode !== undefined) &&
      conflicts.length === 0,
  );

  const reasons = (list: readonly ConflictBody[]): string =>
    list
      .map((c) => {
        // A kind with no library to receive it says so, rather than "the name cannot be built".
        if (c.detail?.code.startsWith('plan.no-')) {
          return messageOf(t, new ApiError(422, c.detail.code, c.detail.params));
        }
        const reason = t(`conflict.${c.reason}` as MessageKey);
        // Only these two name the destination in `path`; the others point at the source file.
        return c.reason === 'destination-exists' || c.reason === 'duplicate-destination'
          ? t('web.queue.conflict.path', { reason, path: c.path })
          : reason;
      })
      .join(', ');

  // The destination of the chosen candidate. An answer that comes after another choice is stale.
  let latest = 0;
  $effect(() => {
    const candidate = selected;
    const destination = chosenLibrary;
    const size = chosenSize;
    const asked = episodeOf !== undefined;
    const picked = chosenEpisode;
    const ticket = ++latest;
    preview = undefined;
    refused = [];
    // What an earlier choice failed on says nothing of this one.
    failure = undefined;
    if (!candidate || (asked && !picked)) {
      previewing = false;
      return;
    }
    previewing = true;
    api
      .post<Preview>(`/api/entries/${entry.id}/preview`, {
        ...toMatchBody(candidate),
        ...(destination !== undefined && { libraryId: destination }),
        ...(size !== undefined && { screenSize: size }),
        ...(picked !== undefined && { episode: picked }),
      })
      .then((answer) => {
        if (ticket === latest) {
          preview = answer;
        }
      })
      .catch((error: unknown) => {
        if (ticket === latest) {
          failure = error;
        }
      })
      .finally(() => {
        if (ticket === latest) {
          previewing = false;
        }
      });
  });

  async function search(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const text = query.trim();
    if (text === '') {
      return;
    }
    searching = true;
    failure = undefined;
    const parameters = [
      `query=${encodeURIComponent(text)}`,
      ...(/^\d{4}$/.test(year.trim()) ? [`year=${year.trim()}`] : []),
      ...(kind !== '' ? [`kind=${kind}`] : []),
    ];
    try {
      results = await api.get<Candidate[]>(`/api/search?${parameters.join('&')}`);
    } catch (error) {
      failure = error;
    } finally {
      searching = false;
    }
  }

  async function confirm(): Promise<void> {
    if (!selected) {
      return;
    }
    // Read now: the await below outlives a change of row, and these must stay this file's.
    const settled: Settled = { id: entry.id, key: settleKey(entry), ignored: false };
    const id = settled.id;
    const label = name;
    busy = true;
    failure = undefined;
    validations.start(id);
    try {
      if (asPlanned) {
        const files = mates.length > 0 ? mates : [entry];
        await startPlanned(files, api.post);
        validations.clear(id);
        ondone(
          files.length > 1
            ? t('web.queue.validated.followed', { name: label, count: files.length - 1 })
            : t('web.queue.validated', { name: label }),
          settled,
        );
        return;
      }
      const outcome = await validate(
        entry,
        {
          candidate: selected,
          libraryId: chosenLibrary,
          screenSize: chosenSize,
          episode: chosenEpisode,
        },
        api.post,
        {
          get: api.get,
          changes: (listener) => onTopics(['progress', 'ready'], listener),
          onprogress: (done, total) => {
            validations.progress(id, done, total);
          },
        },
      );
      validations.clear(id);
      if (outcome.status === 'conflict') {
        refused = outcome.conflicts;
      } else if (outcome.status === 'present') {
        ondone(t('web.queue.present', { name: label }), { ...settled, ignored: true });
      } else {
        ondone(
          outcome.followed > 0
            ? t('web.queue.validated.followed', { name: label, count: outcome.followed })
            : t('web.queue.validated', { name: label }),
          settled,
        );
      }
    } catch (error) {
      failure = error;
      validations.fail(id, error);
    } finally {
      busy = false;
    }
  }

  async function ignore(): Promise<void> {
    const settled: Settled = { id: entry.id, key: settleKey(entry), ignored: true };
    const id = settled.id;
    const label = name;
    busy = true;
    failure = undefined;
    // Marked in the list too, as a validation is: the row must not look free meanwhile.
    validations.start(id);
    try {
      await api.post(`/api/entries/${id}/ignore`);
      validations.clear(id);
      ondone(t('web.queue.ignored', { name: label }), settled);
    } catch (error) {
      failure = error;
      validations.fail(id, error);
    } finally {
      busy = false;
    }
  }

  /** Sets aside the files of the release the library holds; the rest stays to be transferred. */
  async function ignorePresent(): Promise<void> {
    const settled: Settled = { id: entry.id, key: settleKey(entry), ignored: false };
    busy = true;
    failure = undefined;
    try {
      const { ignored, held } = await api.post<{ ignored: number; held: number }>(
        `/api/entries/${settled.id}/ignore-present`,
      );
      ondone(
        held > 0
          ? t('web.arrivals.ignored.held', { ignored, held })
          : t('web.arrivals.ignored', { ignored }),
        settled,
      );
    } catch (error) {
      failure = error;
    } finally {
      busy = false;
    }
  }

  /** The file goes back to "To validate" with its candidate, the library's copy notwithstanding. */
  async function processAnyway(): Promise<void> {
    const settled: Settled = { id: entry.id, key: settleKey(entry), ignored: false };
    const label = name;
    busy = true;
    failure = undefined;
    try {
      await api.post(`/api/entries/${settled.id}/process`);
      ondone(t('web.queue.duplicate.processed', { name: label }), settled);
    } catch (error) {
      failure = error;
    } finally {
      busy = false;
    }
  }

  /** What the panel calls the file: its release when several files go along, its own name else. */
  function label(arrival: Arrival, count: number): string {
    return count > 1 && !arrival.detached && arrival.release
      ? releaseName(arrival.release)
      : arrival.file;
  }
</script>

<article class="card">
  <header>
    <div>
      <h2 class="mono release">{name}</h2>
      <p class="muted mono folder">{folderOf(entry.path)}</p>
    </div>
    <span class="chip {QUEUE_CHIP[status]}">{t(STATUS_LABEL[status])}</span>
  </header>

  {#if status === 'ready'}
    <p class="alert alert-info" role="note">{t('web.queue.ready')}</p>
  {/if}
  {#if entry.detached}
    <p class="alert alert-info" role="note">
      {t('web.queue.detached', { release: entry.release ? releaseName(entry.release) : '' })}
    </p>
  {/if}
  {#if siblings > 1}
    <p class="alert alert-info" role="note">{t('web.queue.release-scope', { count: siblings })}</p>
  {/if}

  {#if duplicate}
    <section aria-labelledby="duplicate-title" class="duplicate">
      <h3 id="duplicate-title">{t('web.queue.duplicate.title')}</h3>
      {#if duplicate.kind === 'other-version'}
        <p class="alert alert-warn" role="note">{duplicateReason}</p>
      {:else}
        <p class="mono duplicate-path">{duplicate.path}</p>
        <p>{duplicateReason}</p>
        {#if duplicate.forced === 'asked'}
          <p class="alert alert-info" role="note">{t('web.queue.duplicate.asked')}</p>
        {/if}
      {/if}
      <p>
        <Link href={libraryLinkOf(duplicate, entry.kind)}>{t('web.queue.duplicate.open')}</Link>
      </p>
    </section>
  {/if}
  {#if entry.presentEpisodes.length > 0 && !present}
    <section aria-labelledby="present-title" class="duplicate">
      <h3 id="present-title">
        {t('web.queue.duplicate.present-episodes', { count: entry.presentEpisodes.length })}
      </h3>
      <ul class="mono duplicate-path">
        {#each entry.presentEpisodes as { file } (file)}<li>{file}</li>{/each}
      </ul>
      <div>
        <Tip text={t('web.tip.ignore-present')}>
          {#snippet children(describedby)}
            <button
              type="button"
              class="btn"
              disabled={locked}
              aria-describedby={describedby}
              onclick={() => void ignorePresent()}
            >
              {t('web.queue.duplicate.ignore-present', { count: entry.presentEpisodes.length })}
            </button>
          {/snippet}
        </Tip>
      </div>
    </section>
  {/if}

  <dl class="tags" aria-label={t('web.queue.detected')}>
    <div class="chip chip-neutral">
      {t(
        `web.queue.kind.${entry.kind === 'movie' ? 'movie' : entry.kind === 'series' ? 'series' : 'unknown'}`,
      )}
    </div>
    {#if entry.title}<div class="chip chip-neutral">{entry.title}</div>{/if}
    {#if entry.year}<div class="chip chip-neutral">{entry.year}</div>{/if}
    {#if entry.resolution}<div class="chip chip-neutral">{entry.resolution}</div>{/if}
  </dl>

  {#if entry.error}
    <p class="alert alert-danger" role="alert">
      {t('web.queue.failed')}: {messageOf(t, new ApiError(0, entry.error.code, entry.error.params))}
    </p>
  {/if}

  {#if !present}
    <section aria-labelledby="candidates-title">
      <h3 id="candidates-title">{t('web.queue.candidates')}</h3>
      {#if entry.candidates.length > 0}
        <CandidateList
          candidates={entry.candidates}
          {selected}
          label={t('web.queue.candidates')}
          onselect={(candidate: Candidate) => {
            selected = candidate;
          }}
        />
        {#if entry.limits.length > 0}
          <div class="alert alert-info unknown" role="status">
            <p>{t('web.queue.limits')}</p>
            <ul>
              {#each entry.limits as { code, value } (code)}
                <li>{t(`web.queue.limit.${code}` as MessageKey, { value: value ?? '' })}</li>
              {/each}
            </ul>
          </div>
        {/if}
        {#if entry.unknownEpisodes.length > 0}
          <div class="alert alert-warn unknown" role="status">
            <p>{t('web.queue.episode-unknown', { count: entry.unknownEpisodes.length })}</p>
            <ul>
              {#each unknownSeasons as { season, known, files } (season)}
                <li>
                  {#if season !== null && !known}
                    {t('web.queue.season-absent', { season })}
                  {:else if season !== null && entry.candidates[0]}
                    <a
                      href={`https://www.themoviedb.org/tv/${entry.candidates[0].id.id}/season/${season}`}
                      target="_blank"
                      rel="noopener noreferrer">{t('web.queue.season-link', { season })}</a
                    >
                  {:else}
                    {t('web.queue.season-none')}
                  {/if}
                  · {t('web.queue.unknown-count', { count: files.length })}
                  {#if files.length <= NAMED_FILES}
                    <span class="names">: {files.join(', ')}</span>
                  {/if}
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      {:else}
        <p class="muted">
          {entry.reason ? `${t(`unrecognized.${entry.reason}` as MessageKey)}. ` : ''}{t(
            'web.queue.no-candidates',
          )}
        </p>
      {/if}
    </section>

    <section aria-labelledby="search-title">
      <h3 id="search-title">{t('web.queue.search.title')}</h3>
      <form class="search" onsubmit={search}>
        <div class="field grow">
          <label for="search-query">{t('web.queue.search.query')}</label>
          <input id="search-query" class="input" type="search" required bind:value={query} />
        </div>
        <div class="field year">
          <label for="search-year">{t('web.queue.search.year')}</label>
          <input
            id="search-year"
            class="input"
            inputmode="numeric"
            pattern="[0-9]{'{4}'}"
            maxlength="4"
            bind:value={year}
          />
        </div>
        <div class="field">
          <label for="search-kind">{t('web.queue.search.kind')}</label>
          <select id="search-kind" class="input" bind:value={kind}>
            <option value="">{t('web.queue.search.kind.any')}</option>
            <option value="movie">{t('web.queue.kind.movie')}</option>
            <option value="series">{t('web.queue.kind.series')}</option>
          </select>
        </div>
        <button type="submit" class="btn" disabled={searching || query.trim() === ''}>
          {searching ? t('web.queue.search.searching') : t('web.queue.search.submit')}
        </button>
      </form>
      {#if results}
        <div class="results" role="status">
          {#if results.length === 0}
            <p class="muted">{t('web.queue.search.none')}</p>
          {:else}
            <CandidateList
              candidates={results}
              {selected}
              label={t('web.queue.search.results')}
              onselect={(candidate: Candidate) => {
                selected = candidate;
              }}
            />
          {/if}
        </div>
      {/if}
    </section>

    {#if episodeOf !== undefined}
      <section aria-labelledby="episode-title">
        <h3 id="episode-title">{t('web.queue.episode')}</h3>
        {#if seasons === undefined}
          <p class="muted">{t('web.queue.episode.loading')}</p>
        {:else if seasons.length === 0}
          <p class="muted">{t('web.queue.episode.none')}</p>
        {:else}
          <div class="episode">
            <div class="field">
              <label for="arrival-season">{t('web.queue.episode.season')}</label>
              <select
                id="arrival-season"
                class="input"
                bind:value={season}
                onchange={() => {
                  episode = '';
                }}
              >
                <option value="" disabled>{t('web.queue.episode.pick')}</option>
                {#each seasons as group (group.season)}
                  <option value={String(group.season)}>
                    {group.season === 0
                      ? t('web.library.season.specials')
                      : t('web.library.season', { season: group.season })}
                  </option>
                {/each}
              </select>
            </div>
            <div class="field grow">
              <label for="arrival-episode">{t('web.queue.episode.episode')}</label>
              <select
                id="arrival-episode"
                class="input"
                disabled={season === ''}
                bind:value={episode}
              >
                <option value="" disabled>{t('web.queue.episode.pick')}</option>
                {#each seasonEpisodes as one (one.episode)}
                  <option value={String(one.episode)}>{episodeLabel(one)}</option>
                {/each}
              </select>
            </div>
          </div>
          <p class="muted hint">{t('web.queue.episode.hint')}</p>
        {/if}
      </section>
    {/if}

    <section aria-labelledby="destination-title" aria-live="polite">
      <h3 id="destination-title">{t('web.queue.destination')}</h3>
      {#if !selected}
        <p class="muted">{t('web.queue.destination.pick')}</p>
      {:else if episodeOf !== undefined && chosenEpisode === undefined}
        <p class="muted">{t('web.queue.destination.pick-episode')}</p>
      {:else if previewing}
        <p class="muted">{t('web.queue.destination.loading')}</p>
      {:else if preview}
        {#if siblings > 1 && preview.folder}
          <p class="mono">{preview.folder}</p>
          <p class="muted">{t('web.queue.destination.folder', { count: siblings })}</p>
        {:else if preview.destination}
          <p class="mono">{preview.destination}</p>
        {/if}
        {#if conflicts.length > 0}
          <p class="alert alert-danger">
            {t('web.queue.conflicts', { reasons: reasons(conflicts) })}
          </p>
        {/if}
      {/if}
      {#if refused.length > 0}
        <p class="alert alert-danger" role="alert">
          {t('web.queue.conflicts', { reasons: reasons(refused) })}
        </p>
      {/if}
    </section>
  {/if}

  {#if shownFailure}
    <p class="alert alert-danger" role="alert">{messageOf(t, shownFailure)}</p>
  {/if}

  {#if present}
    <!-- Nothing to choose: the library holds the file. -->
  {:else if entry.kind !== null && entry.destinationOptions.length === 0}
    <p class="alert alert-warn" role="note">
      {t(`web.queue.library.none.${entry.kind}`)}
      <Link href="/settings#libraries">{t('web.queue.library.none.link')}</Link>
    </p>
  {:else if entry.destinationOptions.length > 0}
    <section aria-labelledby="library-title">
      <h3 id="library-title">{t('web.queue.library')}</h3>
      <select
        id="arrival-library"
        class="input"
        aria-labelledby="library-title"
        bind:value={library}
      >
        {#if automatic}
          <option value={AUTOMATIC_LIBRARY}>{t('web.queue.size.auto')}</option>
        {/if}
        {#each entry.destinationOptions as option (option.id)}
          <option value={option.id}>{option.name}</option>
        {/each}
      </select>
    </section>
  {/if}

  {#if selected && !present}
    <section aria-labelledby="size-title">
      <h3 id="size-title">{t('web.queue.size')}</h3>
      <select id="arrival-size" class="input" aria-labelledby="size-title" bind:value={screenSize}>
        <option value="">{t('web.queue.size.auto')}</option>
        {#each PICTURE_SIZES as option (option)}
          <option value={option}>{option}</option>
        {/each}
      </select>
      <p class="muted hint">{t('web.queue.size.hint')}</p>
    </section>
  {/if}

  <footer>
    {#if present}
      <Tip text={t('web.tip.ignore')}>
        {#snippet children(describedby)}
          <button
            type="button"
            class="btn btn-primary"
            disabled={locked}
            aria-describedby={describedby}
            onclick={() => void ignore()}
          >
            {t('web.queue.ignore')}
          </button>
        {/snippet}
      </Tip>
      <Tip text={t('web.tip.process')}>
        {#snippet children(describedby)}
          <button
            type="button"
            class="btn"
            disabled={locked}
            aria-describedby={describedby}
            onclick={() => void processAnyway()}
          >
            {t('web.queue.duplicate.process')}
          </button>
        {/snippet}
      </Tip>
    {:else}
      <Tip text={asPlanned ? t('web.tip.transfer') : t('web.tip.validate')}>
        {#snippet children(describedby)}
          <button
            type="button"
            class="btn btn-primary"
            disabled={!canValidate}
            aria-describedby={describedby}
            onclick={() => void confirm()}
          >
            {locked
              ? progress && progress.total > 1
                ? t('web.queue.validating.progress', progress)
                : t('web.queue.validating')
              : asPlanned
                ? t('web.queue.transfer')
                : t('web.queue.validate')}
          </button>
        {/snippet}
      </Tip>
      <Tip text={t('web.tip.ignore')}>
        {#snippet children(describedby)}
          <button
            type="button"
            class="btn"
            disabled={locked}
            aria-describedby={describedby}
            onclick={() => void ignore()}
          >
            {t('web.queue.ignore')}
          </button>
        {/snippet}
      </Tip>
    {/if}
  </footer>
</article>

<style>
  .duplicate {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .duplicate p,
  .duplicate ul {
    margin: 0;
  }

  .duplicate-path {
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  ul.duplicate-path {
    padding-left: 18px;
  }

  .unknown {
    margin-top: 12px;
  }

  .unknown p,
  .unknown ul {
    margin: 0;
  }

  .names {
    opacity: 0.85;
  }

  .unknown ul {
    margin-top: 6px;
    padding-left: 18px;
    overflow-wrap: anywhere;
  }

  header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .release {
    font-size: 14px;
    font-weight: 600;
  }

  .folder {
    margin-top: 2px;
    font-size: 11.5px;
  }

  h3 {
    margin-bottom: 8px;
    font-size: 13px;
    color: var(--muted);
    font-weight: 600;
  }

  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0;
  }

  .search {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 12px;
  }

  .episode {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }

  .episode select {
    width: 100%;
  }

  .grow {
    min-width: 0;
    flex: 1 1 200px;
  }

  .year {
    width: 90px;
  }

  .results {
    margin-top: 12px;
  }

  footer {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
</style>
