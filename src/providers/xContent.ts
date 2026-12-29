import { isPublicFetchRequest } from '../cacheKey.ts';

type Fields = Record<string, unknown>;

function object(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rows(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter(object) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function url(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return '';
  const target = URL.parse(value);
  if (!target || !isPublicFetchRequest({ url: value })) return '';
  return target.href.replaceAll('(', '%28').replaceAll(')', '%29');
}

function postLink(id: unknown) {
  return typeof id === 'string' && /^[1-9]\d{0,19}$/u.test(id) ? 'https://x.com/i/status/' + id : '';
}

function mediaLink(item: unknown) {
  if (!object(item)) return '';
  const info = object(item.media_info) ? item.media_info : item;
  const video = rows(info.variants).find((variant) => variant.content_type === 'video/mp4');
  const preview = object(info.preview_image) ? info.preview_image.original_img_url : undefined;
  return url(video?.url) || url(info.original_img_url) || url(info.url) || url(preview);
}

function renderEntity(entity: Fields | undefined, media: Map<string, string>) {
  if (!entity || !object(entity.data)) return '';
  const data = entity.data;
  switch (entity.type) {
    case 'TWEET':
      return postLink(data.tweetId ?? data.tweet_id ?? data.id);
    case 'LINK':
      return url(data.url ?? data.href);
    case 'MARKDOWN': {
      const source = text(data.markdown);
      if (!source || source.trimStart().startsWith('\x60\x60\x60')) return source;
      return '\x60\x60\x60\n' + source + '\n\x60\x60\x60';
    }
    case 'MEDIA':
      return [...rows(data.mediaItems).map((item) => media.get(text(item.mediaId)) || mediaLink(item)), text(data.caption)]
        .filter(Boolean)
        .join('\n');
    default:
      return '';
  }
}

function renderArticle(article: Fields) {
  if (!object(article.content)) return '';
  const { blocks, entityMap } = article.content;
  const media = new Map(rows(article.media_entities).map((item) => [text(item.media_id), mediaLink(item)]));
  const entries = new Map<string, string>();
  for (const entry of rows(entityMap)) {
    if (!object(entry.value) || (typeof entry.key !== 'string' && typeof entry.key !== 'number')) continue;
    entries.set(String(entry.key), renderEntity(entry.value, media));
  }
  const sections: string[] = [];
  let ordinal = 0;
  for (const block of rows(blocks)) {
    const value = text(block.text);
    const links: string[] = [];
    const emitted = new Set<string>();
    for (const range of rows(block.entityRanges)) {
      if (typeof range.key !== 'string' && typeof range.key !== 'number') continue;
      const key = String(range.key);
      const link = entries.get(key);
      if (!link || emitted.has(key)) continue;
      emitted.add(key);
      links.push(link);
    }
    if (block.type !== 'ordered-list-item') ordinal = 0;
    const prefix =
      block.type === 'header-one'
        ? '## '
        : block.type === 'header-two'
          ? '### '
          : block.type === 'blockquote'
            ? '> '
            : block.type === 'unordered-list-item'
              ? '- '
              : block.type === 'ordered-list-item'
                ? String(++ordinal) + '. '
                : '';
    if (value.trim()) sections.push(prefix + value);
    if (links.length) sections.push(links.join('\n'));
    if (block.type === 'atomic' && !links.length && !value.trim()) sections.push('[未解析的嵌入内容]');
  }
  if (!sections.some((part) => part !== '[未解析的嵌入内容]')) return '';
  const title = text(article.title);
  return [title ? '# ' + title : '', mediaLink(article.cover_media), ...sections].filter(Boolean).join('\n\n');
}

export function renderXPost(value: unknown, id: string, requireArticle: boolean): string | undefined {
  if (!object(value) || !object(value.tweet) || value.tweet.id !== id || (value.code !== undefined && value.code !== 200)) return;
  const tweet = value.tweet;
  if (requireArticle && !object(tweet.article)) return;
  const body = object(tweet.article) ? renderArticle(tweet.article) : text(tweet.text);
  if (object(tweet.article) && !body) return;
  const media = object(tweet.media) ? rows(tweet.media.all).map(mediaLink) : [];
  const quote = object(tweet.quote) ? postLink(tweet.quote.id) : '';
  const author = object(tweet.author) ? text(tweet.author.screen_name) : '';
  const content = [body, ...media, quote].filter(Boolean).join('\n\n').trim();
  if (!content) return;
  return [author ? '@' + author : '', text(tweet.created_at), content].filter(Boolean).join('\n\n');
}
