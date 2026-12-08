import { MAX_RESPONSE_BODY_BYTES, requestJSON } from '../../http.ts';
import { errorMessage, isAbortLike, webError } from '../../errors.ts';
import type { PlayerSubtitle } from './api.ts';
import { clock } from './normalize.ts';
import { PROFILE } from './profile.ts';
export interface SubtitleLine {
  from: number;
  to: number;
  content: string;
}
export interface SubtitleTrack {
  lan: string;
  name: string;
  url: string;
  lines: SubtitleLine[];
  error?: string;
}
const MAX_SUBTITLE_CHARS = Math.floor(MAX_RESPONSE_BODY_BYTES / 10);
const PREFERRED = ['zh-CN', 'zh-Hans'];
const aborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;
function absolute(url: string): string {
  if (url.startsWith('//')) return `https:${url}`;
  return url;
}
async function readLines(url: string, signal?: AbortSignal): Promise<SubtitleLine[]> {
  const { data } = await requestJSON<{ body?: Array<{ from?: number; to?: number; content?: string }> }>(url, {
    headers: { 'user-agent': PROFILE.ua, referer: 'https://www.bilibili.com/' },
    provider: 'Bilibili',
    operation: 'subtitles',
    timeoutMs: 15_000,
    signal,
    assertPublic: true,
  });
  return (data?.body ?? []).map((line) => ({
    from: Number(line.from),
    to: Number(line.to),
    content: String(line.content ?? ''),
  }));
}
export async function readSubtitleTracks(list: PlayerSubtitle[], signal?: AbortSignal): Promise<SubtitleTrack[]> {
  if (aborted(signal)) throw webError('B 站字幕读取已取消', 'WEB_ABORTED', { cause: signal?.reason });
  const wanted = list
    .map((raw) => ({
      lan: typeof raw.lan === 'string' ? raw.lan : '',
      name: typeof raw.lan_doc === 'string' ? raw.lan_doc : '',
      url: absolute(typeof raw.subtitle_url === 'string' ? raw.subtitle_url.trim() : ''),
    }))
    .filter((entry) => entry.url !== '');
  if (wanted.length === 0) return [];
  const settled = await Promise.allSettled(wanted.map((entry) => readLines(entry.url, signal)));
  if (aborted(signal)) throw webError('B 站字幕读取已取消', 'WEB_ABORTED', { cause: signal?.reason });
  const tracks: SubtitleTrack[] = [];
  let firstFailure: unknown;
  for (const [index, result] of settled.entries()) {
    const entry = wanted[index];
    if (result.status === 'fulfilled') {
      tracks.push({ ...entry, lines: result.value });
      continue;
    }
    const error = result.reason;
    if (isAbortLike(error)) throw webError('B 站字幕读取已取消', 'WEB_ABORTED', { cause: error });
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
    if (code === 'WEB_PRIVATE_URL' || code === 'WEB_INVALID_URL') {
      throw webError('B 站字幕地址被拒绝', code, { cause: error });
    }
    firstFailure ??= error;
    tracks.push({ ...entry, lines: [], error: errorMessage(error) });
  }
  if (tracks.every((track) => track.error !== undefined)) {
    throw webError('B 站字幕全部读取失败', 'WEB_PROVIDER_ERROR', { cause: firstFailure });
  }
  return tracks;
}
export function renderSubtitles(tracks: SubtitleTrack[], maxChars = MAX_SUBTITLE_CHARS): string {
  const usable = tracks.filter((track) => track.lines.length > 0);
  if (usable.length === 0) return '';
  const chosen = PREFERRED.map((lan) => usable.find((track) => track.lan === lan)).find((track) => track !== undefined) ?? usable[0];
  const names = tracks
    .map((track) => track.name || track.lan)
    .filter((name) => name.length > 0)
    .join('、');
  const failed = tracks.filter((track) => track.error !== undefined).length;
  const header = `【字幕】可选：${names}（正文用 ${chosen.name || chosen.lan}）${failed > 0 ? `；${failed} 条字幕获取失败` : ''}`;
  const rows: string[] = [];
  let used = header.length;
  let cut = false;
  for (const line of chosen.lines) {
    if (!Number.isFinite(line.from)) continue;
    const row = `[${clock(line.from)}] ${line.content}`;
    if (used + row.length + 1 > maxChars) {
      cut = true;
      break;
    }
    rows.push(row);
    used += row.length + 1;
  }
  return [header, ...rows, ...(cut ? [`（字幕过长，已截断于 ${maxChars} 字）`] : [])].join('\n');
}
