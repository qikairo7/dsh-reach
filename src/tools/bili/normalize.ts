import type { VideoInfo } from './api.ts';
function plainText(value: unknown): string {
  let text = String(value ?? '');
  for (;;) {
    const stripped = text.replace(/<[^>]*>/gu, '');
    if (stripped === text) break;
    text = stripped;
  }
  return text.trim();
}
export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
export function searchVideoSources(items: unknown[], maxSnippetChars = 4_000) {
  const sources: Array<{ url: string; title?: string; snippet?: string; publishedAt?: string }> = [];
  for (const raw of items) {
    const card = (raw ?? {}) as { type?: unknown; bvid?: unknown; title?: unknown; description?: unknown; pubdate?: unknown };
    const bvid = typeof card.bvid === 'string' ? card.bvid.trim() : '';
    if (card.type !== 'video' || !/^BV[0-9A-Za-z]+$/u.test(bvid)) continue;
    const title = plainText(card.title);
    const snippet = plainText(card.description).slice(0, maxSnippetChars);
    const seconds = Number(card.pubdate);
    sources.push({
      url: `https://www.bilibili.com/video/${bvid}`,
      ...(title.length > 0 ? { title } : {}),
      ...(snippet.length > 0 ? { snippet } : {}),
      ...(Number.isFinite(seconds) && seconds > 0 ? { publishedAt: new Date(seconds * 1000).toISOString() } : {}),
    });
  }
  return sources;
}
export function videoDetail(info: VideoInfo, subtitles: string): string {
  const title = plainText(info.title);
  const parts: string[] = [`# ${title.length > 0 ? title : 'B 站视频'}`];
  const owner = plainText(info.owner?.name);
  if (owner.length > 0) parts.push(`UP 主：${owner}`);
  const seconds = Number(info.pubdate);
  if (Number.isFinite(seconds) && seconds > 0) parts.push(`发布时间：${new Date(seconds * 1000).toISOString().slice(0, 10)}`);
  const views = Number(info.stat?.view);
  if (Number.isFinite(views) && views >= 0) parts.push(`播放量：${views}`);
  const desc = plainText(info.desc);
  if (desc.length > 0) parts.push('', '简介：', desc);
  const pages = Array.isArray(info.pages) ? info.pages : [];
  if (pages.length > 0) {
    parts.push('', `分 P（${pages.length}）：`);
    for (const page of pages) {
      const label = plainText(page.part);
      parts.push(`P${Number(page.page) || 0} ${label}（${clock(Number(page.duration))}）`);
    }
  }
  const body = parts.join('\n');
  return subtitles.length > 0 ? `${body}\n\n${subtitles}` : body;
}
