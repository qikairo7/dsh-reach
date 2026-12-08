import { webError } from '../../errors.ts';
import { generateB1 } from './sign.ts';

const WEB_BUILD = '6.57.6';
const SIGN_VERSION = '4.4.3';
const APP_ID = 'xhs-pc-web';
const PLATFORM = 'Windows';
export const XHS_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

interface Stage {
  readonly tier: string;
  readonly envConst: number;
  readonly envFpTailHex: string;
}

const STAGES: Record<string, Stage> = {
  security: { tier: '0201', envConst: 1315, envFpTailHex: 'f8536767c9b581635e0744fa8415' },
  coldContent: { tier: '0101', envConst: 1327, envFpTailHex: 'f9536767c9b581635e0744fa8415' },
  steadyContent: { tier: '0301', envConst: 1352, envFpTailHex: 'f9416767c9b581635e0744fa8415' },
};

const STAGE_BY_TIER: Record<string, string> = { '0201': 'security', '0101': 'coldContent', '0301': 'steadyContent' };

export class XhsState {
  readonly cookies: Record<string, string>;
  readonly loadts: number;
  readonly webBuild: string;
  private sequence = 0;
  private readonly stage: Stage;

  constructor(cookies: Record<string, string>) {
    this.cookies = { ...cookies };
    this.loadts = Number(cookies.loadts || Date.now());
    this.webBuild = cookies.webBuild || WEB_BUILD;
    this.stage = STAGES[STAGE_BY_TIER[this.resolveTier()] ?? 'coldContent'] as Stage;
  }

  get a1(): string {
    return this.cookies.a1 ?? '';
  }

  get xsecToken(): string {
    return this.cookies.xsec_token ?? '';
  }

  get documentCookie(): string {
    const hidden = new Set(['web_session', 'secure_session', 'id_token', 'acw_tc']);
    return Object.entries(this.cookies)
      .filter(([key]) => !hidden.has(key))
      .map(([key, value]) => `${key}=${value}`)
      .join('; ');
  }

  resolveTier(): string {
    return this.cookies.gid ? '0301' : '0101';
  }

  assertCredentials(): void {
    if (this.a1.length !== 52) {
      throw webError(
        `小红书 a1 长度不对（${this.a1.length}，应为 52）：cookie 可能不是浏览器导出的登录态`,
        'WEB_PROVIDER_CREDENTIAL_MISSING',
      );
    }
  }

  nextSignContext(): Record<string, unknown> {
    return {
      tier: this.stage.tier,
      now: Date.now(),
      version: Math.floor(Math.random() * 2 ** 32) >>> 0,
      loadts: this.loadts,
      seq: ++this.sequence,
      envConst: this.stage.envConst,
      envFpTail: [...Buffer.from(this.stage.envFpTailHex, 'hex')],
      webBuild: this.webBuild,
      signVersion: SIGN_VERSION,
      appId: APP_ID,
      platform: PLATFORM,
      userAgent: XHS_USER_AGENT,
    };
  }

  currentB1(now: number): string {
    return generateB1({ now });
  }

  dslPair(now: number): string {
    return `${now};`;
  }
}
