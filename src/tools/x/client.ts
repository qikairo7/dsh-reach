import type { BrowserAlias, BrowserProfile, EmulationOS } from 'wreq-js';
import { ProviderRequestError, readResponseText } from '../../http.ts';
import type { Wire } from '../wire.ts';
import { XSearchError, upstreamChanged } from './errors.ts';
import { GraphQLOperation } from './graphql.ts';
import { CookieJar, XHttp, parseCookies } from './http.ts';
import { BROWSER, PROFILE, buildGraphqlHeaders } from './profile.ts';
import { transaction } from './transaction.ts';

const AUTH_CODES = new Set([32, 89, 215, 326, 353]);
const RISK_CODES = new Set([88, 226, 344]);

interface GraphqlError {
  code?: unknown;
  message?: unknown;
}

interface GraphqlResponse {
  errors?: unknown;
  [key: string]: unknown;
}

interface XClientOptions {
  cookie: string;
  timeoutMs?: number;
  browser?: BrowserProfile | BrowserAlias;
  os?: EmulationOS;
  wire?: Wire;
}

interface GraphqlPostOptions {
  referer?: string;
  signal?: AbortSignal;
}

function userIdFromTwid(twid: string | undefined): string {
  return (twid ?? '').replace('u%3D', '').replace('u=', '').replace(/"/g, '').trim();
}

export class XClient {
  declare jar: CookieJar;
  declare http: XHttp;

  constructor({ cookie, timeoutMs = 30_000, browser = BROWSER, os = 'windows', wire }: XClientOptions) {
    this.jar = new CookieJar(parseCookies(cookie));
    this.http = new XHttp({ browser, os, timeoutMs, jar: this.jar, wire });
  }

  get isLoggedIn(): boolean {
    return Boolean(this.jar.get('auth_token'));
  }

  get ct0(): string {
    return this.jar.get('ct0') ?? '';
  }

  get lang(): string {
    return (this.jar.get('lang') || PROFILE.clientLanguage).toLowerCase();
  }

  get userId(): string {
    return userIdFromTwid(this.jar.get('twid'));
  }

  async init(): Promise<void> {
    if (!this.isLoggedIn) {
      throw new XSearchError('未配置 X cookie 的 auth_token：请把浏览器导出的 x.com cookie 存入凭据库', 'X_COOKIE_MISSING');
    }
    if (!this.ct0) {
      throw new XSearchError('X cookie 含 auth_token 但缺 ct0：请把浏览器 cookie 完整复制过来', 'X_COOKIE_INVALID');
    }
  }

  view(): { ct0: string; lang: string; loggedIn: boolean } {
    return { ct0: this.ct0, lang: this.lang, loggedIn: this.isLoggedIn };
  }

  async graphqlPostQuery(
    operationName: string,
    variables: Record<string, unknown>,
    options: GraphqlPostOptions = {},
  ): Promise<GraphqlResponse> {
    const op = new GraphQLOperation(operationName);
    const res = await this.http.request(
      {
        method: 'POST',
        url: op.url(),
        json: op.jsonBody(variables),
        headers: buildGraphqlHeaders(op.url(), this.view(), {
          xctid: transaction().generate('POST', op.path()),
          referer: options.referer,
        }),
      },
      options.signal,
    );
    return this.checkGraphQL(res);
  }

  async checkGraphQL(res: Response): Promise<GraphqlResponse> {
    const body = await this.readJson(res);
    const errors = body?.errors;
    if (Array.isArray(errors) && errors.length > 0) throw this.mapErrors(errors);
    return body;
  }

  async readJson(res: Response): Promise<GraphqlResponse> {
    let text: string;
    try {
      text = await readResponseText(res, { provider: 'X', operation: 'read', tooLargeCode: 'WEB_INVALID_RESPONSE' });
    } catch (error) {
      if (error instanceof ProviderRequestError && error.code === 'WEB_INVALID_RESPONSE') throw upstreamChanged('X 响应体超过 10 MB');
      throw error;
    }
    if (!res.ok) throw this.httpError(res.status, text);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw upstreamChanged(`X 返回的不是 JSON（HTTP ${res.status}）`);
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw upstreamChanged(`X 返回的不是对象（HTTP ${res.status}）`);
    return body as GraphqlResponse;
  }

  httpError(status: number, text: string): XSearchError {
    let errors: unknown;
    try {
      errors = JSON.parse(text)?.errors;
    } catch {
      errors = undefined;
    }
    if (Array.isArray(errors) && errors[0]?.code != null) return this.mapErrors(errors);
    if (status === 401 || status === 403) {
      return new XSearchError(`X 登录态失效或 cookie 无效（HTTP ${status}）：请重新导入浏览器 cookie`, 'X_COOKIE_INVALID');
    }
    if (status === 429) return new XSearchError('X 限流（HTTP 429）：请稍后再试', 'X_RISK_CONTROL');
    if (status === 400 || status === 404 || status === 422) return upstreamChanged(`X 接口返回 HTTP ${status}`);
    return new XSearchError(`X 返回 HTTP ${status}`, 'X_UPSTREAM');
  }

  mapErrors(errors: GraphqlError[]): XSearchError {
    const code = errors[0]?.code;
    const message = errors.map((error) => error?.message ?? error).join('; ');
    if (code != null && AUTH_CODES.has(Number(code))) return new XSearchError(`X 登录态失效：${message}`, 'X_COOKIE_INVALID');
    if (code != null && RISK_CODES.has(Number(code))) return new XSearchError(`X 风控/限流：${message}`, 'X_RISK_CONTROL');
    return upstreamChanged(message);
  }
}
