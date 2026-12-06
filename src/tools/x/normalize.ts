import { X_HOST } from './profile.ts';

interface MediaVariant {
  content_type?: unknown;
  bitrate?: number;
  url?: unknown;
}

interface MediaItem {
  type?: unknown;
  id_str?: unknown;
  media_url_https?: unknown;
  original_info?: { width?: unknown; height?: unknown };
  video_info?: { variants?: MediaVariant[]; duration_millis?: unknown };
}

interface MediaContainer {
  media?: MediaItem[];
}

interface TweetLegacy {
  id_str?: unknown;
  full_text?: unknown;
  created_at?: unknown;
  favorite_count?: unknown;
  reply_count?: unknown;
  bookmark_count?: unknown;
  retweet_count?: unknown;
  screen_name?: unknown;
  name?: unknown;
  extended_entities?: MediaContainer;
  entities?: MediaContainer;
}

interface XUser {
  rest_id?: unknown;
  core?: { screen_name?: unknown; name?: unknown };
  legacy?: TweetLegacy;
}

interface XTweet {
  __typename?: unknown;
  rest_id?: unknown;
  legacy?: TweetLegacy;
  core?: { user_results?: { result?: XUser } };
  views?: { count?: unknown };
  note_tweet?: { note_tweet_results?: { result?: { text?: unknown } } };
  tweet?: XTweet;
}

interface TimelineContent {
  itemContent?: TimelineContent;
  tweet_results?: { result?: XTweet };
  cursorType?: unknown;
  value?: string;
}

interface TimelineEntry {
  entryId?: unknown;
  content?: TimelineContent;
}

interface MediaEntry {
  id: string;
  type: string;
  url: unknown;
  width: number | null;
  height: number | null;
  duration: number | null;
}

function count(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(String(value).replaceAll(',', ''));
  return Number.isFinite(number) ? Math.round(number) : null;
}

const id = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
const str = (value: unknown): string | null => (value === null || value === undefined || value === '' ? null : String(value));

function url(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value);
  if (s.startsWith('//')) return 'https:' + s;
  if (s.startsWith('http://')) return 'https://' + s.slice(7);
  return s;
}

function time(value: unknown): string | null {
  if (value === null || value === undefined || value === '' || value === 0 || value === '0') return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function unwrap(result: XTweet | null | undefined): XTweet | null | undefined {
  if (result?.__typename === 'TweetWithVisibilityResults') return result.tweet ?? result;
  return result;
}

function screenNameOf(user: XUser | null | undefined): string | null {
  return str(user?.core?.screen_name ?? user?.legacy?.screen_name);
}

const userUrl = (screenName: string): string => `${X_HOST}/${screenName}`;
const tweetUrl = (tweetId: string, screenName: string | null): string =>
  screenName ? `${X_HOST}/${screenName}/status/${tweetId}` : `${X_HOST}/i/status/${tweetId}`;

export function userRef(user: XUser | null | undefined) {
  if (!user) return null;
  const screenName = screenNameOf(user);
  const userId = user.rest_id ?? user.legacy?.id_str;
  if (userId === null || userId === undefined || userId === '') return null;
  return {
    id: id(userId),
    name: str(user.core?.name ?? user.legacy?.name),
    url: screenName ? userUrl(screenName) : null,
  };
}

function mediaOf(legacy: TweetLegacy) {
  const list = (legacy.extended_entities ?? legacy.entities ?? {}).media ?? [];
  const media: MediaEntry[] = [];
  for (const item of list) {
    const info = item.original_info ?? {};
    if (item.type === 'photo') {
      media.push({
        id: id(item.id_str),
        type: 'image',
        url: item.media_url_https ?? null,
        width: count(info.width),
        height: count(info.height),
        duration: null,
      });
      continue;
    }
    const mp4 = (item.video_info?.variants ?? []).filter((variant) => variant.content_type === 'video/mp4');
    const best = mp4.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
    if (!best) continue;
    const millis = item.video_info?.duration_millis;
    media.push({
      id: id(item.id_str),
      type: 'video',
      url: best.url,
      width: count(info.width),
      height: count(info.height),
      duration: millis === null || millis === undefined ? null : Number(millis) / 1000,
    });
  }
  return { media, cover: url(list[0]?.media_url_https) };
}

function textOf(tweet: XTweet): string | null {
  return str(tweet.note_tweet?.note_tweet_results?.result?.text ?? tweet.legacy?.full_text);
}

export function item(raw: XTweet) {
  const tweet = unwrap(raw) as XTweet;
  const legacy = tweet.legacy ?? {};
  const author = tweet.core?.user_results?.result;
  const tweetId = id(tweet.rest_id ?? legacy.id_str);
  const { media, cover } = mediaOf(legacy);
  const kind = media.some((entry) => entry.type === 'video') ? 'video' : media.length > 0 ? 'image' : 'text';
  return {
    id: tweetId,
    kind,
    url: tweetUrl(tweetId, screenNameOf(author)),
    text: textOf(tweet),
    author: userRef(author),
    created_at: time(legacy.created_at),
    cover,
    media,
    stats: {
      views: count(tweet.views?.count),
      likes: count(legacy.favorite_count),
      comments: count(legacy.reply_count),
      collects: count(legacy.bookmark_count),
      shares: count(legacy.retweet_count),
    },
  };
}

function* walkEntries(node: unknown): Generator<TimelineEntry> {
  if (Array.isArray(node)) {
    for (const value of node) yield* walkEntries(value);
  } else if (node && typeof node === 'object') {
    if ('entryId' in node && 'content' in node) yield node as TimelineEntry;
    for (const value of Object.values(node)) yield* walkEntries(value);
  }
}

export function tweetResults(response: unknown): XTweet[] {
  const out: XTweet[] = [];
  for (const entry of walkEntries(response)) {
    if (!String(entry.entryId).startsWith('tweet-')) continue;
    const result = entry.content?.itemContent?.tweet_results?.result;
    if (unwrap(result)?.rest_id) out.push(result as XTweet);
  }
  return out;
}

export function cursorOf(response: unknown, direction = 'Bottom'): string | null {
  for (const entry of walkEntries(response)) {
    const content = entry.content ?? {};
    for (const holder of [content, content.itemContent ?? {}]) {
      if (holder && typeof holder === 'object' && holder.cursorType === direction && holder.value) return holder.value;
    }
  }
  return null;
}
