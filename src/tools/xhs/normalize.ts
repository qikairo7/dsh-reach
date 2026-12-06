const NOTE_WEB = 'https://www.xiaohongshu.com';
const SECONDS_TIMESTAMP_MAX = 1e11;

export function noteUrl(id: string, token: unknown, source = 'pc_search'): string {
  const bare = `${NOTE_WEB}/explore/${id}`;
  const value = typeof token === 'string' ? token.trim() : '';
  return value.length === 0 ? bare : `${bare}?xsec_token=${encodeURIComponent(value)}&xsec_source=${source}`;
}

interface NoteCard {
  note_id?: unknown;
  display_title?: unknown;
  title?: unknown;
  desc?: unknown;
  time?: unknown;
  type?: unknown;
  user?: { nickname?: unknown };
}

interface SearchCard {
  id?: unknown;
  xsec_token?: unknown;
  note_card?: NoteCard;
}

function plainText(value: unknown): string {
  let text = String(value ?? '');
  for (;;) {
    const stripped = text.replace(/<[^>]*>/gu, '');
    if (stripped === text) break;
    text = stripped;
  }
  return text.trim();
}

function publishedAt(value: unknown): string | undefined {
  const at = Number(value);
  if (!Number.isFinite(at) || at <= 0) return undefined;
  return new Date(at < SECONDS_TIMESTAMP_MAX ? at * 1000 : at).toISOString();
}

export function searchNoteSources(items: unknown[], maxSnippetChars = 4_000) {
  const sources: Array<{ url: string; title?: string; snippet?: string; publishedAt?: string }> = [];
  for (const raw of items) {
    if (raw === null || typeof raw !== 'object') continue;
    const card = raw as SearchCard;
    const note = card.note_card;
    if (note === null || typeof note !== 'object') continue;
    const id = plainText(card.id) || plainText(note.note_id);
    if (!/^[0-9a-z]+$/iu.test(id)) continue;
    const title = plainText(note.display_title) || plainText(note.title);
    const author = plainText(note.user?.nickname);
    const label = title.length === 0 ? author : author.length === 0 ? title : `${author}: ${title}`;
    const snippet = plainText(note.desc).slice(0, maxSnippetChars);
    const at = publishedAt(note.time);
    sources.push({
      url: noteUrl(id, card.xsec_token),
      ...(label.length > 0 ? { title: label } : {}),
      ...(snippet.length > 0 ? { snippet } : {}),
      ...(at === undefined ? {} : { publishedAt: at }),
    });
  }
  return sources;
}
