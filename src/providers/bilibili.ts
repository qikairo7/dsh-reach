import { errorMessage, isAbortLike, isSeamError, webError } from '../errors.ts';
import { bilibiliFetchTarget } from '../host.ts';
import { nav, playerInfo, searchVideos, videoInfo } from '../tools/bili/api.ts';
import type { VideoInfo } from '../tools/bili/api.ts';
import { BiliSearchError } from '../tools/bili/errors.ts';
import { createHttp, hasSession } from '../tools/bili/http.ts';
import type { BiliHttp } from '../tools/bili/http.ts';
import { searchVideoSources, videoDetail } from '../tools/bili/normalize.ts';
import { BROWSER } from '../tools/bili/profile.ts';
import { readSubtitleTracks, renderSubtitles } from '../tools/bili/subtitles.ts';
import type { Wire } from '../tools/wire.ts';
import { textResult } from './shared.ts';
export const BILIBILI_PROVIDER_ID = 'bilibili';
function failureCode(code: string): string {
  if (code === 'BILI_COOKIE_MISSING' || code === 'BILI_COOKIE_INVALID') return 'WEB_PROVIDER_CREDENTIAL_MISSING';
  if (code === 'BILI_RISK_CONTROL' || code === 'BILI_CAPTCHA') return 'WEB_RATE_LIMITED';
  return code === 'BILI_UPSTREAM_CHANGED' ? 'WEB_INVALID_RESPONSE' : 'WEB_PROVIDER_ERROR';
}
function fetchFailureCode(code: string): string {
  if (code === 'BILI_COOKIE_MISSING' || code === 'BILI_COOKIE_INVALID') return 'WEB_PROVIDER_CREDENTIAL_MISSING';
  if (code === 'BILI_RISK_CONTROL' || code === 'BILI_CAPTCHA') return 'WEB_RATE_LIMITED';
  return 'WEB_PROVIDER_ERROR';
}
function pickCid(info: VideoInfo, page: number | undefined): string | number | undefined {
  const pages = Array.isArray(info.pages) ? info.pages : [];
  const wanted = page ?? 1;
  const chosen = pages.find((entry) => Number(entry.page) === wanted) ?? pages[0];
  return chosen?.cid ?? info.cid;
}
export interface BilibiliRouterSettings {
  bilibiliTools: { enabled?: boolean; cookieRef?: string };
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
}
export type BilibiliKeyResolver = (reference: string | undefined) => Promise<string | undefined>;
export class BilibiliProvider {
  settings: () => BilibiliRouterSettings;
  resolveKey: BilibiliKeyResolver;
  wire: Wire | undefined;
  constructor({ settings, resolveKey, wire }: { settings: () => BilibiliRouterSettings; resolveKey: BilibiliKeyResolver; wire?: Wire }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
    this.wire = wire;
  }
  get id(): string {
    return BILIBILI_PROVIDER_ID;
  }
  get title(): string {
    return 'Bilibili';
  }
  get description(): { en: string; zh: string } {
    return {
      en: 'Bilibili video search, plus video-page fetch that prepends the title, parts and caption timeline; cookie auth, off by default.',
      zh: 'B 站视频搜索，以及视频页抓取：取标题、分 P 与带 [mm:ss] 时间轴的字幕；用登录 cookie 走网页端，默认关闭。',
    };
  }
  available(): boolean {
    const config = this.settings().bilibiliTools;
    return config?.enabled === true && (config.cookieRef?.trim().length ?? 0) > 0;
  }
  async ready(): Promise<boolean> {
    const config = this.settings().bilibiliTools;
    const reference = config?.cookieRef?.trim() ?? '';
    if (config?.enabled !== true || reference === '') return false;
    return Boolean(await this.resolveKey(reference).catch(() => undefined));
  }
  async openClient(reference: string): Promise<BiliHttp> {
    const cookie = await this.resolveKey(reference);
    if (cookie === undefined) throw webError(`B 站 cookie 凭据没有配置（${reference}）`, 'WEB_PROVIDER_CREDENTIAL_MISSING');
    if (!hasSession(cookie))
      throw new BiliSearchError('B 站 cookie 缺少 SESSDATA：请存入浏览器导出的 bilibili.com cookie', 'BILI_COOKIE_MISSING');
    return createHttp(BROWSER, Math.min(Number(this.settings().requestTimeoutMs) || 30_000, 30_000), cookie, this.wire);
  }
  async search(request: { query?: unknown }, signal?: AbortSignal) {
    const settings = this.settings();
    const config = settings.bilibiliTools;
    if (config?.enabled !== true) throw webError('B 站搜索已关闭（bilibiliTools.enabled=false）', 'WEB_PROVIDER_UNAVAILABLE');
    const reference = config.cookieRef?.trim() ?? '';
    if (reference === '') throw webError('B 站 cookie 引用名没有配置', 'WEB_PROVIDER_CREDENTIAL_MISSING');
    try {
      const http = await this.openClient(reference);
      const keys = await nav(http, signal);
      const items = await searchVideos(http, keys, String(request.query ?? ''), signal);
      return { sources: searchVideoSources(items, settings.maxSnippetChars), truncated: false };
    } catch (error) {
      if (isSeamError(error)) throw error;
      if (isAbortLike(error)) throw webError('B 站搜索已取消', 'WEB_ABORTED', { cause: error });
      const mapped = error instanceof BiliSearchError ? failureCode(error.code) : undefined;
      throw webError(`B 站搜索失败：${errorMessage(error)}`, mapped ?? 'WEB_PROVIDER_ERROR', { cause: error });
    }
  }
  async fetch(request: { url: string }, signal?: AbortSignal) {
    const settings = this.settings();
    const config = settings.bilibiliTools;
    const target = bilibiliFetchTarget(request.url);
    if (target === undefined) throw webError('B 站抓取只认视频页（https://www.bilibili.com/video/BV…）', 'WEB_INVALID_URL');
    if (config?.enabled !== true) throw webError('B 站抓取已关闭（bilibiliTools.enabled=false）', 'WEB_PROVIDER_UNAVAILABLE');
    const reference = config.cookieRef?.trim() ?? '';
    if (reference === '') throw webError('B 站 cookie 引用名没有配置', 'WEB_PROVIDER_CREDENTIAL_MISSING');
    try {
      if (signal?.aborted === true) throw webError('B 站抓取已取消', 'WEB_ABORTED', { cause: signal.reason });
      const http = await this.openClient(reference);
      const keys = await nav(http, signal);
      const info = await videoInfo(http, keys, target.bvid, signal);
      const cid = pickCid(info, target.page);
      if (cid === undefined || info.aid === undefined) throw new BiliSearchError('视频详情没有返回 aid/cid', 'BILI_UPSTREAM_CHANGED');
      const player = await playerInfo(http, keys, info.aid, cid, signal);
      const tracks = await readSubtitleTracks(player.subtitle?.subtitles ?? [], signal);
      return textResult(request.url, videoDetail(info, renderSubtitles(tracks)), settings.maxFetchChars);
    } catch (error) {
      if (isSeamError(error)) throw error;
      if (isAbortLike(error)) throw webError('B 站抓取已取消', 'WEB_ABORTED', { cause: error });
      const mapped = error instanceof BiliSearchError ? fetchFailureCode(error.code) : undefined;
      throw webError(`B 站抓取失败：${errorMessage(error)}`, mapped ?? 'WEB_PROVIDER_ERROR', { cause: error });
    }
  }
}
