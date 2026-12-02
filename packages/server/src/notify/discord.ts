import { basename, sep } from 'node:path';
import type { Translate } from '@kinoshelf/i18n';
import type { Notification, WorkInfo } from './message.js';

/** What a card needs beside the notification, from the configuration. */
export interface CardContext {
  /** The labels of the card (field names, button); none, a card has only the title and text. */
  readonly translate?: Translate;
  /** The address the UI is opened at, without a trailing slash; none, no button. */
  readonly publicUrl?: string;
  readonly libraries: readonly {
    readonly id: string;
    readonly name: string;
    readonly source: string;
    readonly typed: boolean;
  }[];
}

/** One color per kind of message: green done, red failed, amber to review, Raidtech cyan for a test. */
export const DISCORD_COLORS: Record<Notification['event'], number> = {
  transferred: 0x2ecc71,
  failed: 0xe74c3c,
  'needs-review': 0xf5a623,
  test: 0x16b8e8,
};

/** TMDB's poster at a width Discord shows as a thumbnail. */
const POSTER_URL = 'https://image.tmdb.org/t/p/w342';
/** Discord takes 10 embeds a message; the last place says how many works were left out. */
const MAX_EMBEDS = 10;
/** Episodes named in a work's card before it only counts them. */
const MAX_EPISODES = 30;

/** Discord's limits (title 256, description 4096, field value 1024, footer 2048). */
const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

interface Embed {
  title?: string;
  description?: string;
  color: number;
  author?: { name: string };
  thumbnail?: { url: string };
  fields?: { name: string; value: string; inline: boolean }[];
  footer?: { text: string };
  timestamp?: string;
}

interface WorkGroup {
  readonly work: WorkInfo;
  readonly kind: 'movie' | 'series';
  readonly files: NonNullable<Notification['files']>;
}

/** The files that went through, one group per work (a show's episodes together). */
function doneWorks(notification: Notification): WorkGroup[] {
  const groups = new Map<string, WorkGroup>();
  for (const file of notification.files ?? []) {
    if (file.status !== 'done' || !file.work) {
      continue;
    }
    const kind = file.kind ?? (file.work.season === undefined ? 'movie' : 'series');
    const key = `${kind}|${String(file.work.tmdbId ?? `${file.work.title}|${String(file.work.year)}`)}`;
    const group = groups.get(key) ?? { work: file.work, kind, files: [] };
    groups.set(key, { ...group, files: [...group.files, file] });
  }
  return [...groups.values()];
}

/** The library a file landed in: the one whose folder holds it, the deepest when they nest. */
function libraryOf(path: string | null, context: CardContext): string | undefined {
  if (path === null) {
    return undefined;
  }
  return context.libraries
    .filter(({ source }) => path.startsWith(source.endsWith(sep) ? source : source + sep))
    .sort((a, b) => b.source.length - a.source.length)[0]?.name;
}

const episodeLabel = (season?: number, episode?: number): string | undefined =>
  season === undefined || episode === undefined
    ? undefined
    : `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;

function workEmbed(group: WorkGroup, color: number, context: CardContext): Embed {
  const { work, files } = group;
  const t = context.translate;
  const title = work.year === undefined ? work.title : `${work.title} (${String(work.year)})`;
  const episodes = [
    ...new Set(files.flatMap((file) => episodeLabel(file.work?.season, file.work?.episode) ?? [])),
  ].sort();
  const sizes = [...new Set(files.flatMap((file) => file.work?.screenSize ?? []))];
  const library = libraryOf(files[0]?.destination ?? null, context);
  const fields = t
    ? [
        ...(library ? [{ name: t('notify.card.library'), value: library, inline: true }] : []),
        ...(sizes.length > 0
          ? [{ name: t('notify.card.quality'), value: cut(sizes.join(', '), 1024), inline: true }]
          : []),
      ]
    : [];
  const listed =
    episodes.length > MAX_EPISODES ? [...episodes.slice(0, MAX_EPISODES), '…'] : episodes;
  return {
    title: cut(
      group.kind === 'series' && t && episodes.length > 1
        ? `${title} · ${t('notify.card.episodes', { count: episodes.length })}`
        : title,
      256,
    ),
    ...(listed.length > 0 && { description: cut(listed.join(' · '), 4096) }),
    color,
    ...(work.posterPath && { thumbnail: { url: `${POSTER_URL}${work.posterPath}` } }),
    ...(fields.length > 0 && { fields }),
    // The release it came from, as its file or folder was named.
    ...(files[0] && { footer: { text: cut(basename(files[0].path), 2048) } }),
  };
}

/**
 * The body of a Discord webhook: cards (embeds) instead of text, one per work that went through,
 * or one telling what happened; a link button to the page of what needs a look, when the address
 * of the UI is known. `buttons` says whether the URL must ask Discord to keep it.
 */
export function discordPayload(
  notification: Notification,
  context: CardContext,
): { body: object; buttons: boolean } {
  const color = DISCORD_COLORS[notification.event];
  const works = notification.event === 'transferred' ? doneWorks(notification) : [];
  let embeds: Embed[];
  if (works.length > 0) {
    const shown = works.length > MAX_EMBEDS ? works.slice(0, MAX_EMBEDS - 1) : works;
    embeds = shown.map((group) => workEmbed(group, color, context));
    const left = works.length - shown.length;
    if (left > 0 && context.translate) {
      embeds.push({ description: context.translate('notify.card.more', { count: left }), color });
    }
    embeds[0] = { author: { name: cut(notification.title, 256) }, ...embeds[0], color };
  } else {
    embeds = [
      {
        title: cut(notification.title, 256),
        description: cut(notification.message, 4096),
        color,
      },
    ];
  }
  const last = embeds.length - 1;
  embeds[last] = { ...(embeds[last] as Embed), timestamp: notification.at };

  const label =
    notification.event === 'needs-review'
      ? context.translate?.('notify.card.review')
      : notification.event === 'failed'
        ? context.translate?.('notify.card.history')
        : undefined;
  const button =
    label !== undefined && context.publicUrl !== undefined && notification.link !== undefined
      ? {
          type: 2,
          style: 5,
          label: cut(label, 80),
          url: `${context.publicUrl}${notification.link}`,
        }
      : undefined;

  return {
    body: {
      embeds,
      ...(button && { components: [{ type: 1, components: [button] }] }),
      // A release named `@everyone` must not ping the whole channel: a file name is not a mention.
      allowed_mentions: { parse: [] },
    },
    buttons: button !== undefined,
  };
}
