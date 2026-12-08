import { errorMessage, isAbortLike, isSeamError, webError } from '../errors.ts';
import { searchNotes } from '../tools/xhs/api.ts';
import { XhsError } from '../tools/xhs/errors.ts';
import { createHttp, cookieMap, hasSession, XHS_BROWSER } from '../tools/xhs/http.ts';
import type { XhsHttp } from '../tools/xhs/http.ts';
import { searchNoteSources } from '../tools/xhs/normalize.ts';
import { XhsState } from '../tools/xhs/state.ts';
import type { Wire } from '../tools/wire.ts';

export const XHS_PROVIDER_ID = 'xhs';

const XHS_FAILURE_CODES = new Map([
  ['XHS_COOKIE_MISSING', 'WEB_PROVIDER_CREDENTIAL_MISSING'],
  ['XHS_COOKIE_INVALID', 'WEB_PROVIDER_CREDENTIAL_MISSING'],
  ['XHS_CAPTCHA', 'WEB_RATE_LIMITED'],
  ['XHS_RISK_CONTROL', 'WEB_RATE_LIMITED'],
  ['XHS_RATE_LIMITED', 'WEB_RATE_LIMITED'],
  ['XHS_UPSTREAM_CHANGED', 'WEB_INVALID_RESPONSE'],
  ['XHS_NETWORK', 'WEB_PROVIDER_ERROR'],
]);

const SITE_OPERATOR = /(?:^|\s)site:(?:[a-z0-9-]+\.)*xiaohongshu\.com(?=$|[\s/])/giu;

function searchKeyword(query: unknown): string {
  return String(query ?? '')
    .replace(SITE_OPERATOR, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export interface XhsRouterSettings {
  xhsTools: { enabled?: boolean; cookieRef?: string };
  requestTimeoutMs: number;
  maxSnippetChars: number;
}

export type XhsKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

export class XhsProvider {
  settings: () => XhsRouterSettings;
  resolveKey: XhsKeyResolver;
  declare wire: Wire | undefined;
  constructor({ settings, resolveKey, wire }: { settings: () => XhsRouterSettings; resolveKey: XhsKeyResolver; wire?: Wire }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
    this.wire = wire;
  }
  get id(): string {
    return XHS_PROVIDER_ID;
  }
  get title(): string {
    return 'Xiaohongshu';
  }
  get description(): { en: string; zh: string } {
    return {
      en: 'Xiaohongshu note search read from the signed-in web endpoint; it needs your own login cookie and stays off by default.',
      zh: '小红书笔记搜索：用你自己的登录 cookie 走网页端只读接口，默认关闭，风控最严。',
    };
  }
  available(): boolean {
    const section = this.settings().xhsTools;
    return section?.enabled === true && Boolean(section.cookieRef?.trim());
  }
  async ready(): Promise<boolean> {
    const section = this.settings().xhsTools;
    if (!section?.enabled) return false;
    const reference = section.cookieRef?.trim() ?? '';
    if (reference.length === 0) return false;
    const resolved = await this.resolveKey(reference).catch(() => undefined);
    return resolved !== undefined && resolved.length > 0;
  }
  async openClient(reference: string): Promise<{ http: XhsHttp; state: XhsState }> {
    const cookie = await this.resolveKey(reference);
    if (cookie === undefined) throw webError(`小红书 cookie 凭据没有配置（${reference}）`, 'WEB_PROVIDER_CREDENTIAL_MISSING');
    const cookies = cookieMap(cookie);
    if (!hasSession(cookies)) {
      throw new XhsError('小红书 cookie 缺少 a1 或 web_session：请存入浏览器导出的 xiaohongshu.com cookie', 'XHS_COOKIE_MISSING');
    }
    const state = new XhsState(cookies);
    state.assertCredentials();
    return {
      http: createHttp(XHS_BROWSER, Math.min(Number(this.settings().requestTimeoutMs) || 30_000, 30_000), this.wire),
      state,
    };
  }
  async search(request: { query?: unknown }, signal?: AbortSignal) {
    const settings = this.settings();
    const config = settings.xhsTools;
    if (config?.enabled !== true) throw webError('小红书搜索已关闭（xhsTools.enabled=false）', 'WEB_PROVIDER_UNAVAILABLE');
    const reference = config.cookieRef?.trim() ?? '';
    if (reference === '') throw webError('小红书 cookie 引用名没有配置', 'WEB_PROVIDER_CREDENTIAL_MISSING');
    const keyword = searchKeyword(request.query);
    if (keyword === '') throw webError('小红书搜索需要关键词：site:xiaohongshu.com 后面没有内容', 'WEB_PROVIDER_ERROR');
    try {
      if (signal?.aborted === true) throw webError('小红书搜索已取消', 'WEB_ABORTED', { cause: signal.reason });
      const { http, state } = await this.openClient(reference);
      const items = await searchNotes(http, state, keyword, {}, signal);
      return { sources: searchNoteSources(items, settings.maxSnippetChars), truncated: false };
    } catch (error) {
      if (isSeamError(error)) throw error;
      if (isAbortLike(error)) throw webError('小红书搜索已取消', 'WEB_ABORTED', { cause: error });
      const mapped = error instanceof XhsError ? XHS_FAILURE_CODES.get(error.code) : undefined;
      throw webError(`小红书搜索失败：${errorMessage(error)}`, mapped ?? 'WEB_PROVIDER_ERROR', { cause: error });
    }
  }
}
