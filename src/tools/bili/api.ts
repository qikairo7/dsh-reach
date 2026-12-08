import type { BiliHttp } from './http.ts';
import { checkBusiness, readJson, upstreamChanged } from './errors.ts';
import { API, MAIN, SEARCH_ORIGIN, buildHeaders } from './profile.ts';
import { dmImgParams } from './sign.ts';
import { encWbi, extractKey, mixinKey, qvId, quotePlus, type Pairs } from './wbi.ts';
export interface WbiKeys {
  imgKey: string;
  subKey: string;
}
export interface VideoInfo {
  aid?: number;
  bvid?: string;
  cid?: number;
  title?: string;
  desc?: string;
  pubdate?: number;
  owner?: { name?: string };
  stat?: { view?: number };
  pages?: Array<{ page?: number; part?: string; duration?: number; cid?: number }>;
}
export interface PlayerSubtitle {
  lan?: string;
  lan_doc?: string;
  subtitle_url?: string;
}
export interface PlayerInfo {
  subtitle?: { subtitles?: PlayerSubtitle[] };
}
export interface SearchOptions {
  page?: number;
  order?: string;
  searchType?: string;
}
function searchParams(keyword: string, options: SearchOptions): Pairs {
  const page = options.page ?? 1;
  return [
    ['__refresh__', 'true'],
    ['_extra', ''],
    ['ad_resource', '5654'],
    ['category_id', ''],
    ['context', ''],
    ['dynamic_offset', (page - 1) * 24],
    ['from_source', ''],
    ['from_spmid', '333.337'],
    ['gaia_vtoken', ''],
    ['highlight', 1],
    ['keyword', keyword],
    ['order', options.order ?? 'totalrank'],
    ['page', page],
    ['page_size', 42],
    ['platform', 'pc'],
    ['qv_id', qvId()],
    ['search_type', options.searchType ?? 'video'],
    ['single_column', 0],
    ['source_tag', 3],
    ['web_location', '1430654'],
  ];
}
function signedQuery(params: Pairs, keys: WbiKeys, withDm = false): string {
  const all = withDm ? [...params, ...dmImgParams()] : params;
  const signed = encWbi(all, mixinKey(keys.imgKey, keys.subKey), Math.floor(Date.now() / 1000));
  return signed.map(([k, v]) => `${quotePlus(String(k))}=${quotePlus(String(v))}`).join('&');
}
export async function nav(http: BiliHttp, signal?: AbortSignal): Promise<WbiKeys> {
  const body = await readJson(await http.request(`${API}/x/web-interface/nav`, buildHeaders({ accept: '*/*' }), signal));
  checkBusiness(body);
  const image = body.data?.wbi_img;
  if (image?.img_url === undefined || image.sub_url === undefined) throw upstreamChanged('nav 没有返回 wbi_img，无法签名');
  return { imgKey: extractKey(image.img_url), subKey: extractKey(image.sub_url) };
}
export async function searchVideos(
  http: BiliHttp,
  keys: WbiKeys,
  keyword: string,
  signal?: AbortSignal,
  options: SearchOptions = {},
): Promise<unknown[]> {
  const params = searchParams(keyword, options);
  const headers = buildHeaders({ origin: SEARCH_ORIGIN, referer: `${SEARCH_ORIGIN}/all?keyword=${encodeURIComponent(keyword)}` });
  const body = await readJson(await http.request(`${API}/x/web-interface/wbi/search/type?${signedQuery(params, keys)}`, headers, signal));
  checkBusiness(body);
  const result = body.data?.result;
  if (!Array.isArray(result)) throw upstreamChanged('search 没有返回 result 数组');
  return result;
}
export async function videoInfo(http: BiliHttp, keys: WbiKeys, bvid: string, signal?: AbortSignal): Promise<VideoInfo> {
  const headers = buildHeaders({ origin: MAIN, referer: `${MAIN}/video/${bvid}` });
  const query = signedQuery([['bvid', bvid]], keys);
  const body = await readJson(await http.request(`${API}/x/web-interface/wbi/view?${query}`, headers, signal));
  checkBusiness(body);
  if (body.data === null || typeof body.data !== 'object' || Array.isArray(body.data)) throw upstreamChanged('view 没有返回 data');
  return body.data as VideoInfo;
}
export async function playerInfo(
  http: BiliHttp,
  keys: WbiKeys,
  aid: number | string,
  cid: number | string,
  signal?: AbortSignal,
): Promise<PlayerInfo> {
  const headers = buildHeaders({ origin: MAIN, referer: `${MAIN}/` });
  const params: Pairs = [
    ['aid', aid],
    ['cid', cid],
    ['isGaiaAvoided', 'false'],
    ['web_location', '1315873'],
  ];
  const body = await readJson(await http.request(`${API}/x/player/wbi/v2?${signedQuery(params, keys, true)}`, headers, signal));
  checkBusiness(body);
  if (body.data === null || typeof body.data !== 'object' || Array.isArray(body.data)) throw upstreamChanged('player 没有返回 data');
  return body.data as PlayerInfo;
}
