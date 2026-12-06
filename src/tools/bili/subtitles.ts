import { MAX_RESPONSE_BODY_BYTES, requestJSON } from '../../http.ts';
import type { PlayerSubtitle } from './api.ts';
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
}
const MAX_SUBTITLE_CHARS = Math.floor(MAX_RESPONSE_BODY_BYTES / 10);
const PREFERRED = ['zh-CN', 'zh-Hans'];
function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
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
  });
  return (data?.body ?? []).map((line) => ({
    from: Number(line.from),
    to: Number(line.to),
    content: String(line.content ?? ''),
  }));
}
export async function readSubtitleTracks(list: PlayerSubtitle[], signal?: AbortSignal): Promise<SubtitleTrack[]> {
  const tracks: SubtitleTrack[] = [];
  for (const raw of list) {
    const url = absolute(typeof raw.subtitle_url === 'string' ? raw.subtitle_url.trim() : '');
    if (url === '') continue;
    const lines = await readLines(url, signal).catch(() => []);
    tracks.push({
      lan: typeof raw.lan === 'string' ? raw.lan : '',
      name: typeof raw.lan_doc === 'string' ? raw.lan_doc : '',
      url,
      lines,
    });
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
  const header = `【字幕】可选：${names}（正文用 ${chosen.name || chosen.lan}）`;
  const rows: string[] = [];
  let used = header.length;
  let cut = false;
  for (const line of chosen.lines) {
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
