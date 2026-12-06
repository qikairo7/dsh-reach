import { randomUUID } from 'node:crypto';
import { checkBusiness, readJson, upstreamChanged } from './errors.ts';
import type { XhsHttp } from './http.ts';
import { signedPost } from './http.ts';
import type { XhsState } from './state.ts';

export const SEARCH_ORIGIN = 'https://so.xiaohongshu.com';
export const SEARCH_PATH = '/api/sns/web/v2/search/notes';

const IMAGE_FORMATS = ['jpg', 'webp', 'avif'];
const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz';
const NOTE_TYPE_TAGS = ['不限', '视频笔记', '普通笔记'];
const NOTE_TIME_TAGS = ['不限', '一天内', '一周内', '半年内'];

export interface SearchNoteOptions {
  page?: number;
  sort?: string;
  noteType?: number;
  searchId?: string;
  noteTime?: number;
}

export function searchId(now = Date.now()): string {
  let value = (BigInt(now) << 64n) + BigInt(Math.ceil(0x7ffffffe * Math.random()));
  if (value === 0n) return '0';
  let out = '';
  while (value > 0n) {
    out = `${BASE36[Number(value % 36n)]}${out}`;
    value /= 36n;
  }
  return out;
}

export function searchNotesBody(keyword: string, options: SearchNoteOptions = {}): Record<string, unknown> {
  const sort = options.sort ?? 'general';
  const noteType = options.noteType ?? 0;
  const noteTime = options.noteTime ?? 0;
  const data: Record<string, unknown> = {
    keyword,
    page: options.page ?? 1,
    page_size: 20,
    search_id: options.searchId ?? searchId(),
    sort,
    note_type: noteType,
    ext_flags: [],
    geo: '',
    image_formats: IMAGE_FORMATS,
    session_id: randomUUID(),
  };
  if (noteTime !== 0) {
    data.filters = [
      { tags: [sort], type: 'sort_type' },
      { tags: [NOTE_TYPE_TAGS[noteType] ?? '不限'], type: 'filter_note_type' },
      { tags: [NOTE_TIME_TAGS[noteTime] ?? '不限'], type: 'filter_note_time' },
      { tags: ['不限'], type: 'filter_note_range' },
      { tags: ['不限'], type: 'filter_pos_distance' },
    ];
  }
  return data;
}

export async function searchNotes(
  http: XhsHttp,
  state: XhsState,
  keyword: string,
  options: SearchNoteOptions = {},
  signal?: AbortSignal,
): Promise<unknown[]> {
  const request = signedPost(state, SEARCH_ORIGIN, SEARCH_PATH, searchNotesBody(keyword, options));
  const body = await readJson(await http.send(request, signal));
  const data = checkBusiness(body) as { items?: unknown } | null | undefined;
  const items = data?.items;
  if (!Array.isArray(items)) throw upstreamChanged('search 没有返回 items 数组');
  return items;
}
