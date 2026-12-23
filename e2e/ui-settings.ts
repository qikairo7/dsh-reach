#!/usr/bin/env node
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { evidenceLine, redact } from '../scripts/verify-live/shared.ts';
import {
  cssColorAlpha,
  checkConflictUndoClearsFailure,
  checkFetchModeMenuAccess,
  checkForcedColorsHost,
  checkHiddenFieldConsistency,
  checkLongErrorContainment,
  checkNonValueHelpTypography,
  checkNumericFieldHelp,
  checkSaveConflictInActionArea,
  checkVisibleControlsAndSaveBar,
  createSettingsContext,
  fetchPolicyReadable,
  fetchPolicyTextReadable,
  hasVisibleCssColor,
  inspectFetchPolicy,
  isTransparentCssColor,
  measureHoverTransition,
  type HoverVisualSample,
  type UiBehaviorCheckResult,
} from './ui-settings-behavior.ts';

interface BrowserAnimationEffect {
  getComputedTiming(): { readonly duration: number | string };
}

interface BrowserAnimation {
  currentTime: number | null;
  readonly playState: string;
  readonly effect: BrowserAnimationEffect | null;
  pause(): void;
  play(): void;
}

interface BrowserElement {
  readonly className: string;
  readonly textContent: string | null;
  readonly value: string;
  readonly disabled: boolean;
  scrollTop: number;
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly scrollHeight: number;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  click(): void;
  focus(): void;
  closest(selector: string): BrowserElement | null;
  querySelector(selector: string): BrowserElement | null;
  querySelectorAll(selector: string): BrowserNodeList;
  getBoundingClientRect(): { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  getAnimations(options?: { readonly subtree?: boolean }): readonly BrowserAnimation[];
  contains(other: BrowserElement | null): boolean;
}

interface BrowserNodeList extends Iterable<BrowserElement> {
  readonly length: number;
  readonly [index: number]: BrowserElement;
}

interface BrowserDocument {
  readonly activeElement: BrowserElement | null;
  readonly body: { readonly scrollHeight: number };
  querySelector(selector: string): BrowserElement | null;
  querySelectorAll(selector: string): BrowserNodeList;
  getElementById(id: string): BrowserElement | null;
}

interface BrowserComputedStyle {
  readonly color: string;
  readonly backgroundColor: string;
  readonly fontWeight: string;
  readonly boxSizing: string;
  readonly transitionDuration: string;
  readonly animationDuration: string;
  readonly transform: string;
  readonly outlineStyle: string;
  readonly display: string;
  readonly visibility: string;
  readonly opacity: string;
}

interface MotionReport {
  readonly rootPresent: boolean;
  readonly moving: number;
  readonly rowTransition: number;
  readonly detailAnimation: number;
  readonly controls: {
    readonly rows: number;
    readonly choices: number;
    readonly details: number;
    readonly fetchMode: number;
    readonly fetchPolicy: number;
    readonly searchTabs: number;
    readonly advancedToggle: number;
    readonly advancedBody: number;
  };
}

declare const document: BrowserDocument;
declare const window: {
  scrollTo(x: number, y: number): void;
  requestAnimationFrame(callback: (time: number) => void): number;
  matchMedia(query: string): { readonly matches: boolean };
  readonly innerWidth: number;
  readonly innerHeight: number;
};
declare function getComputedStyle(element: BrowserElement, pseudo?: string): BrowserComputedStyle;

function evidence(
  metric: string,
  baseline: string | number,
  treatment: string | number,
  delta: string | number,
  threshold: string,
): string {
  return evidenceLine(metric, String(baseline), String(treatment), String(delta), threshold);
}

const sessionPath = process.argv[2];
if (sessionPath === undefined || sessionPath === '') {
  console.log('用法：pnpm e2e:ui <会话文件路径>');
  process.exit(1);
}

const rawSession: unknown = JSON.parse(await readFile(sessionPath, 'utf8'));
if (
  rawSession === null ||
  typeof rawSession !== 'object' ||
  !('artifactDir' in rawSession) ||
  typeof rawSession.artifactDir !== 'string' ||
  !('loginUrl' in rawSession) ||
  typeof rawSession.loginUrl !== 'string'
) {
  throw new Error('会话文件缺少 artifactDir 或 loginUrl');
}
const { artifactDir, loginUrl } = rawSession;
await mkdir(artifactDir, { recursive: true });

type HostLanguage = 'zh' | 'en';

interface HostLanguageCopy {
  readonly htmlLang: string;
  readonly option: string;
  readonly quickTitle: string;
  readonly saveLabel: string;
  readonly modeLabels: readonly string[];
  readonly fetchModeLabels: readonly string[];
}

const HOST_LANGUAGE_COPY: Record<HostLanguage, HostLanguageCopy> = {
  zh: {
    htmlLang: 'zh-CN',
    option: '中文',
    quickTitle: '搜索与阅读',
    saveLabel: '保存',
    modeLabels: ['自动', '快速', '深度'],
    fetchModeLabels: ['快速', '干净'],
  },
  en: {
    htmlLang: 'en',
    option: 'English',
    quickTitle: 'Search and reading',
    saveLabel: 'Save',
    modeLabels: ['Auto', 'Fast', 'Deep'],
    fetchModeLabels: ['Fast', 'Clean'],
  },
};

interface HostLanguageState {
  readonly lang: string | null;
  readonly quickTitle: string | null;
  readonly modeLabels: readonly string[];
  readonly saveLabel: string | null;
  readonly fetchModeLabel: string | null;
  readonly fetchPolicyText: string | null;
}

interface UiSettingsSnapshot {
  readonly searchMode: string;
  readonly fastMaxFallbacks: string;
  readonly requestTimeoutMs: string;
  readonly intentRouting: string;
  readonly anysearchEnabled: string;
  readonly keenableApiKeyEnv: string;
  readonly keenableKeyCount: number;
}

const FETCH_MODE_TRIGGER_LOCAL = '[data-field="fetchMode"] :is(.dshws-fetch-control, .dshws-field-control) button';
const FETCH_MODE_TRIGGER = `[data-card="quick"] ${FETCH_MODE_TRIGGER_LOCAL}`;
const INTENT_ROUTING_SWITCH = '#dsh-reach-advanced-panel-search [data-field="intentRouting"] [role="switch"]';
const ANYSEARCH_SWITCH = '[data-service-row="anysearch"] [role="switch"]';

function safeMessage(error: unknown): string {
  const message =
    error !== null && (typeof error === 'object' || typeof error === 'function') && 'message' in error ? error.message : undefined;
  return redact(String(message ?? error), loginUrl);
}

async function gotoLogin(page: Page): Promise<void> {
  try {
    await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });
  } catch (error) {
    const name = error !== null && (typeof error === 'object' || typeof error === 'function') && 'name' in error ? error.name : undefined;
    throw new Error(`打开登录链接失败（${String(name ?? 'Error')}）`);
  }
}

async function dismissGuide(page: Page, expectGuide: boolean): Promise<void> {
  if (expectGuide) {
    await page
      .waitForFunction(
        () =>
          [...document.querySelectorAll('button')].some(
            (button) =>
              button.getAttribute('aria-label') === '关闭' ||
              button.getAttribute('aria-label') === 'Close' ||
              ['继续', 'Continue'].includes((button.textContent ?? '').trim()),
          ),
        null,
        { timeout: 15_000 },
      )
      .catch(() => undefined);
  }
  let readyStreak = 0;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const action = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button')];
      const target = buttons.find(
        (button) =>
          button.getAttribute('aria-label') === '关闭' ||
          button.getAttribute('aria-label') === 'Close' ||
          ['继续', 'Continue', '关闭', 'Close'].includes((button.textContent ?? '').trim()),
      );
      if (target !== undefined) {
        target.click();
        return 'clicked';
      }
      const sidebar = document.querySelector('button[aria-label="插件"], button[aria-label="Plugins"]');
      if (sidebar !== null && sidebar.closest('[inert]') === null) return 'ready';
      return 'wait';
    });
    if (action === 'ready') {
      readyStreak += 1;
      if (readyStreak >= (expectGuide ? 3 : 1)) return;
    } else {
      readyStreak = 0;
    }
    await page.waitForTimeout(action === 'wait' ? 250 : 400);
  }
}

async function scrollPluginList(page: Page): Promise<void> {
  await page.evaluate(() => {
    const containers = [...document.querySelectorAll('*')].filter((element) => String(element.className).includes('pageBody'));
    for (const container of containers) container.scrollTop = container.scrollHeight;
    window.scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForTimeout(500);
}

async function closeOnboardingDialogs(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const acted = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (dialog === null) return false;
      const cont = [...dialog.querySelectorAll('button')].find((button) => ['继续', 'Continue'].includes(button.textContent?.trim() ?? ''));
      if (cont !== undefined) {
        cont.click();
        return true;
      }
      const close = dialog.querySelector("button[aria-label='关闭'], button[aria-label='Close']");
      if (close !== null) {
        close.click();
        return true;
      }
      return false;
    });
    if (!acted) return;
    await page.waitForTimeout(500);
  }
}

async function enterSettings(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="插件"], button[aria-label="Plugins"]') !== null ||
      [...document.querySelectorAll('button')].some(
        (button) =>
          button.getAttribute('aria-label') === '关闭' ||
          button.getAttribute('aria-label') === 'Close' ||
          ['继续', 'Continue'].includes((button.textContent ?? '').trim()),
      ),
  );
  await closeOnboardingDialogs(page);
  await dismissGuide(page, true);
  await page.locator('button[aria-label="插件"], button[aria-label="Plugins"]').first().click();
  await page.waitForTimeout(800);
  await dismissGuide(page, false);
  await scrollPluginList(page);
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="查看 DSH-Reach"]') !== null ||
      document.querySelector('button[aria-label="View DSH-Reach"]') !== null ||
      [...document.querySelectorAll('button')].some((button) => (button.textContent ?? '').trim() === 'DSH-Reach'),
  );
  await closeOnboardingDialogs(page);
  try {
    await page.locator('button[aria-label="查看 DSH-Reach"], button[aria-label="View DSH-Reach"]').first().click();
  } catch {
    await page.evaluate(() => {
      const target =
        document.querySelector('button[aria-label="查看 DSH-Reach"], button[aria-label="View DSH-Reach"]') ??
        [...document.querySelectorAll('button')].find((button) => (button.textContent ?? '').trim() === 'DSH-Reach');
      target?.click();
    });
  }
  const outcome = await page.waitForFunction(() => {
    if (document.querySelector('[data-slot-error="plugins.bundle.config"]') !== null) return 'slot-error';
    const settings = document.querySelector('[data-page="settings"]');
    return settings !== null && settings.getAttribute('aria-busy') !== 'true' ? 'ready' : false;
  });
  if ((await outcome.jsonValue()) === 'slot-error') {
    await screenshot(page, 'ui-smoke-fail-settings.png');
    throw new Error('plugins.bundle.config 配置插槽挂载失败，未出现设置页');
  }
  await page.waitForTimeout(1000);
  await closeOnboardingDialogs(page);
}

async function waitSaveEnabled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')].find((item) => ['保存', 'Save'].includes((item.textContent ?? '').trim()));
    return button !== undefined && !button.disabled;
  });
}

async function waitSaveDisabled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')].find((item) => ['保存', 'Save'].includes((item.textContent ?? '').trim()));
    return button !== undefined && button.disabled;
  });
}

async function clickSave(page: Page): Promise<void> {
  await waitSaveEnabled(page);
  await page.getByRole('button', { name: /^(保存|Save)$/u, exact: true }).click();
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')].find((item) => {
      const label = (item.textContent ?? '').trim();
      return ['保存', 'Save', '保存中…', 'Saving…'].includes(label);
    });
    if (button === undefined) return false;
    if (!['保存', 'Save'].includes((button.textContent ?? '').trim())) return false;
    return button.disabled || document.querySelector('[data-save-failure]') !== null;
  });
  const failures = await page.locator('[data-save-failure]').count();
  if (failures > 0) throw new Error(`保存失败：出现 ${failures} 个失败提示`);
}

async function hostLanguageState(page: Page): Promise<HostLanguageState> {
  return page.evaluate((fetchModeSelector) => {
    const quick = document.querySelector('[data-card="quick"]');
    const save = [...document.querySelectorAll('button')].find((button) => ['保存', 'Save'].includes((button.textContent ?? '').trim()));
    const fetchTrigger = quick?.querySelector(fetchModeSelector) ?? null;
    const fetchPolicy = quick?.querySelector('[data-fetch-policy]') ?? null;
    return {
      lang: document.querySelector('html')?.getAttribute('lang') ?? null,
      quickTitle: quick?.getAttribute('aria-label') ?? null,
      modeLabels: [...document.querySelectorAll('[data-field="searchMode"] [role="tab"]')].map((tab) => (tab.textContent ?? '').trim()),
      saveLabel: save === undefined ? null : (save.textContent ?? '').trim(),
      fetchModeLabel: fetchTrigger === null ? null : (fetchTrigger.textContent ?? '').trim(),
      fetchPolicyText: fetchPolicy === null ? null : (fetchPolicy.textContent ?? '').trim(),
    };
  }, FETCH_MODE_TRIGGER_LOCAL);
}

function matchesLanguageCopy(state: HostLanguageState, copy: HostLanguageCopy): boolean {
  const policyLanguageOk =
    state.fetchPolicyText !== null &&
    fetchPolicyTextReadable(state.fetchPolicyText) &&
    (copy.htmlLang === 'zh-CN' ? /[\u4e00-\u9fff]/u.test(state.fetchPolicyText) : /[A-Za-z]/u.test(state.fetchPolicyText));
  return (
    state.lang === copy.htmlLang &&
    state.quickTitle === copy.quickTitle &&
    state.saveLabel === copy.saveLabel &&
    state.modeLabels.length === copy.modeLabels.length &&
    state.modeLabels.every((label, index) => label === copy.modeLabels[index]) &&
    state.fetchModeLabel !== null &&
    copy.fetchModeLabels.includes(state.fetchModeLabel) &&
    policyLanguageOk
  );
}

async function switchHostLanguage(
  page: Page,
  target: HostLanguage,
): Promise<{ readonly before: HostLanguageState; readonly after: HostLanguageState }> {
  const copy = HOST_LANGUAGE_COPY[target];
  const before = await hostLanguageState(page);
  const directTrigger = page
    .locator('button[aria-haspopup="dialog"][aria-label="设置"], button[aria-haspopup="dialog"][aria-label="Settings"]')
    .first();
  const accountTrigger = page.locator('button[aria-label="账号菜单"], button[aria-label="Account menu"]').first();
  if (await directTrigger.isVisible().catch(() => false)) {
    await directTrigger.click();
  } else if (await accountTrigger.isVisible().catch(() => false)) {
    await accountTrigger.click();
    const settingsItem = page
      .getByRole('menuitem')
      .filter({ hasText: /^(设置|Settings)/u })
      .first();
    await settingsItem.waitFor({ state: 'visible', timeout: 5000 });
    await settingsItem.click();
  } else {
    throw new Error('找不到设置入口：设置按钮与账号菜单均不可见');
  }
  const dialog = page.locator('[data-shortcut-modal="settings"]');
  await dialog.waitFor({ state: 'visible', timeout: 5000 });
  const general = dialog
    .locator('nav button')
    .filter({ hasText: /^(通用设置|General)$/u })
    .first();
  if ((await general.count()) > 0 && (await general.isVisible().catch(() => false))) await general.click();
  const selector = dialog
    .locator('button[aria-haspopup="menu"]')
    .filter({ hasText: /^(中文|English)/u })
    .first();
  await selector.waitFor({ state: 'visible', timeout: 5000 });
  await selector.click();
  const option = page.getByRole('menuitem', { name: copy.option, exact: true }).last();
  await option.waitFor({ state: 'visible', timeout: 5000 });
  await option.click();
  await page.waitForFunction((lang) => document.querySelector('html')?.getAttribute('lang') === lang, copy.htmlLang, {
    timeout: 5000,
  });
  await page.waitForFunction(() => document.querySelectorAll('[role="menuitem"]').length === 0, undefined, {
    timeout: 5000,
  });
  const close = dialog.getByRole('button', { name: /^(关闭|Close)$/u }).first();
  if ((await close.count()) > 0 && (await close.isVisible().catch(() => false))) await close.click();
  else await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForFunction(
    (quickTitle) => document.querySelector('[data-card="quick"]')?.getAttribute('aria-label') === quickTitle,
    copy.quickTitle,
    { timeout: 5000 },
  );
  await page.waitForTimeout(500);
  const after = await hostLanguageState(page);
  return { before, after };
}

async function reenter(page: Page): Promise<void> {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await enterSettings(page);
}

async function reportVerdict(page: Page, label: string, passed: boolean, file: string): Promise<void> {
  console.log(`${label}：${passed ? '通过' : '失败'}`);
  if (!passed) await screenshot(page, file);
}

async function reportFailure(page: Page, label: string, file: string, error: unknown): Promise<void> {
  console.log(`${label}：失败（${safeMessage(error)}）`);
  await screenshot(page, file);
}

async function closeQuietly(page: Page | undefined): Promise<void> {
  if (page !== undefined) await page.close().catch(() => undefined);
}

async function runSmokeGroup(page: Page | (() => Page), label: string, file: string, run: () => Promise<boolean>): Promise<void> {
  let passed = false;
  try {
    const result = await run();
    const target = typeof page === 'function' ? page() : page;
    await reportVerdict(target, label, result, file);
    passed = result;
  } catch (error) {
    const target = typeof page === 'function' ? page() : page;
    await reportFailure(target, label, file, error);
  }
  results.push(passed);
}

async function ensureVisible(page: Page, selector: string): Promise<void> {
  const target = page.locator(selector).first();
  if (await target.isVisible().catch(() => false)) return;
  await target.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(500);
}

async function openGlobalAdvanced(page: Page): Promise<void> {
  const toggle = page.locator('.dshws-global-advanced-toggle');
  if ((await toggle.getAttribute('aria-expanded').catch(() => '')) !== 'true') {
    await toggle.scrollIntoViewIfNeeded().catch(() => undefined);
    await toggle.click();
    await page.waitForFunction(() => document.querySelector('.dshws-global-advanced-toggle')?.getAttribute('aria-expanded') === 'true');
  }
  await ensureVisible(page, '.dshws-global-advanced-body');
}

type AdvancedToggleMotion = 'animated' | 'reduced';

interface AdvancedToggleProbe {
  readonly reducedMotion: boolean;
  readonly expandedBefore: string | null;
  readonly expandedAfter: string | null;
  readonly animations: number;
  readonly runningAnimations: number;
  readonly originalPlayState: string | null;
  readonly restoredPlayState: string | null;
  readonly duration: number | null;
  readonly sampleTime: number | null;
  readonly rotationDegrees: number | null;
  readonly rootScrollWidth: number;
  readonly rootClientWidth: number;
  readonly rootLeft: number;
  readonly rootRight: number;
  readonly arrowLeft: number;
  readonly arrowRight: number;
  readonly arrowWidth: number;
  readonly arrowHeight: number;
}

interface AdvancedToggleLayoutResult {
  readonly passed: boolean;
  readonly failures: readonly string[];
  readonly observation: Record<string, unknown>;
}

async function checkAdvancedToggleLayout(page: Page, motion: AdvancedToggleMotion): Promise<AdvancedToggleLayoutResult> {
  await page
    .locator('.dshws-global-advanced-toggle')
    .first()
    .scrollIntoViewIfNeeded()
    .catch(() => undefined);
  const probe: AdvancedToggleProbe = await page.evaluate(async (mode) => {
    const root = document.querySelector('[data-page="settings"]');
    const toggle = document.querySelector('.dshws-global-advanced-toggle');
    const arrow = toggle?.querySelector('.dshws-chevron') ?? null;
    const body = document.querySelector('#dsh-reach-advanced');
    if (root === null || toggle === null || arrow === null || body === null) {
      throw new Error('settings root, advanced toggle, arrow, or advanced body is missing');
    }
    const expandedBefore = toggle.getAttribute('aria-expanded');
    if (expandedBefore !== 'false' || body.getAttribute('data-open') !== 'false') {
      throw new Error(
        `advanced panel was not collapsed before first-expansion check: expanded=${String(expandedBefore)} open=${String(body.getAttribute('data-open'))}`,
      );
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    toggle.click();
    await Promise.resolve();
    const expandedAfter = toggle.getAttribute('aria-expanded');
    const openAfter = body.getAttribute('data-open');
    if (expandedAfter !== 'true' || openAfter !== 'true') {
      throw new Error(`advanced panel did not expand: expanded=${String(expandedAfter)} open=${String(openAfter)}`);
    }
    void getComputedStyle(arrow).transform;
    void arrow.getBoundingClientRect();
    const animations = arrow.getAnimations();
    const states = animations.map((animation) => ({
      animation,
      currentTime: animation.currentTime,
      playState: animation.playState,
      paused: animation.playState === 'running' || animation.playState === 'pending',
    }));
    const runningAnimations = states.filter((state) => state.paused).length;
    for (const state of states) if (state.paused) state.animation.pause();
    const readAngle = (): number => {
      const transform = getComputedStyle(arrow).transform;
      if (transform === '' || transform === 'none') return 0;
      const values = transform
        .slice(transform.indexOf('(') + 1, transform.lastIndexOf(')'))
        .split(',')
        .map((part) => Number.parseFloat(part.trim()));
      if ((transform.startsWith('matrix(') || transform.startsWith('matrix3d(')) && values.length >= 2) {
        const angle = (Math.atan2(values[1] ?? 0, values[0] ?? 0) * 180) / Math.PI;
        return angle < 0 ? angle + 360 : angle;
      }
      return Number.NaN;
    };
    const timed = states.find((state) => {
      if (!state.paused) return false;
      const timing = state.animation.effect?.getComputedTiming();
      return timing !== undefined && typeof timing.duration === 'number' && timing.duration > 0;
    });
    const duration =
      timed === undefined
        ? null
        : (() => {
            const timing = timed.animation.effect?.getComputedTiming();
            return timing !== undefined && typeof timing.duration === 'number' ? timing.duration : null;
          })();
    let sampleTime: number | null = null;
    let rotationDegrees: number | null = null;
    if (mode === 'animated' && timed !== undefined && duration !== null && duration > 0) {
      let bestDistance = Number.POSITIVE_INFINITY;
      const steps = Math.max(4, Math.ceil(duration * 2));
      for (let index = 0; index <= steps; index += 1) {
        const time = (duration * index) / steps;
        timed.animation.currentTime = time;
        const angle = readAngle();
        if (!Number.isFinite(angle)) continue;
        const distance = Math.abs(angle - 45);
        if (distance < bestDistance) {
          bestDistance = distance;
          sampleTime = time;
          rotationDegrees = angle;
        }
      }
      if (sampleTime !== null) {
        timed.animation.currentTime = sampleTime;
        rotationDegrees = readAngle();
      }
    } else {
      rotationDegrees = readAngle();
    }
    const arrowRect = arrow.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const rootScrollWidth = root.scrollWidth;
    const rootClientWidth = root.clientWidth;
    const rootLeft = rootRect.left;
    const rootRight = rootRect.left + rootRect.width;
    const arrowLeft = arrowRect.left;
    const arrowRight = arrowRect.left + arrowRect.width;
    const arrowWidth = arrowRect.width;
    const arrowHeight = arrowRect.height;
    for (const state of states) {
      if (!state.paused) continue;
      state.animation.currentTime = state.currentTime ?? 0;
      state.animation.play();
    }
    const restoredPlayState = timed === undefined ? null : timed.animation.playState;
    const originalPlayState = timed === undefined ? null : timed.playState;
    toggle.click();
    return {
      reducedMotion,
      expandedBefore,
      expandedAfter,
      animations: animations.length,
      runningAnimations,
      originalPlayState,
      restoredPlayState,
      duration,
      sampleTime,
      rotationDegrees,
      rootScrollWidth,
      rootClientWidth,
      rootLeft,
      rootRight,
      arrowLeft,
      arrowRight,
      arrowWidth,
      arrowHeight,
    };
  }, motion);
  const failures: string[] = [];
  if (probe.rootScrollWidth > probe.rootClientWidth) {
    failures.push(
      `settings root overflows horizontally during advanced expansion: scrollWidth=${probe.rootScrollWidth} clientWidth=${probe.rootClientWidth}`,
    );
  }
  const arrowOverflowRight = probe.arrowRight - probe.rootRight;
  const arrowOverflowLeft = probe.rootLeft - probe.arrowLeft;
  if (arrowOverflowRight > 0.5) {
    failures.push(
      `advanced arrow overflows settings root on the right by ${arrowOverflowRight.toFixed(2)}px: arrowRight=${probe.arrowRight} rootRight=${probe.rootRight}`,
    );
  }
  if (arrowOverflowLeft > 0.5) {
    failures.push(
      `advanced arrow overflows settings root on the left by ${arrowOverflowLeft.toFixed(2)}px: arrowLeft=${probe.arrowLeft} rootLeft=${probe.rootLeft}`,
    );
  }
  if (probe.arrowWidth <= 0 || probe.arrowHeight <= 0) {
    failures.push(`advanced arrow has no measurable box: ${probe.arrowWidth}x${probe.arrowHeight}`);
  }
  if (motion === 'animated') {
    if (probe.runningAnimations === 0) failures.push('advanced arrow transition was not running when sampled');
    if (probe.duration === null || probe.duration <= 0) failures.push('advanced arrow transform animation was not created');
    if (probe.sampleTime === null || probe.rotationDegrees === null) {
      failures.push('advanced arrow animation did not expose a midpoint sample');
    } else if (Math.abs(probe.rotationDegrees - 45) > 2) {
      failures.push(`advanced arrow did not reach 45 degrees: ${probe.rotationDegrees.toFixed(2)} at ${probe.sampleTime}ms`);
    }
    if (probe.originalPlayState === 'running' || probe.originalPlayState === 'pending') {
      if (probe.restoredPlayState === 'paused' || probe.restoredPlayState === 'idle' || probe.restoredPlayState === null) {
        failures.push(
          `advanced arrow playback was not restored: original=${String(probe.originalPlayState)} restored=${String(probe.restoredPlayState)}`,
        );
      }
    }
  } else {
    if (!probe.reducedMotion) failures.push('prefers-reduced-motion reduce is not active for the reduced-motion arrow check');
    if (probe.runningAnimations !== 0) {
      failures.push(`reduced motion still started ${probe.runningAnimations} arrow animation(s)`);
    }
    if (probe.rotationDegrees === null || Math.abs(probe.rotationDegrees - 180) > 2) {
      failures.push(`reduced motion arrow did not settle at 180 degrees: ${String(probe.rotationDegrees)}`);
    }
  }
  let collapsed = false;
  try {
    await page.waitForFunction(
      () => {
        const toggle = document.querySelector('.dshws-global-advanced-toggle');
        const body = document.querySelector('#dsh-reach-advanced');
        return (
          toggle?.getAttribute('aria-expanded') === 'false' && body?.getAttribute('data-open') === 'false' && body.hasAttribute('inert')
        );
      },
      undefined,
      { timeout: 5000 },
    );
    collapsed = true;
  } catch (error) {
    failures.push(`advanced panel did not return to collapsed state: ${safeMessage(error)}`);
  }
  return {
    passed: failures.length === 0,
    failures,
    observation: {
      mode: motion,
      collapsed,
      rootOverflowX: probe.rootScrollWidth - probe.rootClientWidth,
      arrowOverflowRight,
      arrowOverflowLeft,
      ...probe,
    },
  };
}

async function motionReportOf(page: Page): Promise<MotionReport> {
  return page.evaluate((fetchModeSelector) => {
    const root = document.querySelector('[data-page="settings"]');
    if (root === null) {
      return {
        rootPresent: false,
        moving: 0,
        rowTransition: 0,
        detailAnimation: 0,
        controls: {
          rows: 0,
          choices: 0,
          details: 0,
          fetchMode: 0,
          fetchPolicy: 0,
          searchTabs: 0,
          advancedToggle: 0,
          advancedBody: 0,
        },
      };
    }
    const rows = [...root.querySelectorAll('[data-service-row]')];
    const details = [...root.querySelectorAll('[data-service-detail]')];
    return {
      rootPresent: true,
      moving: [root, ...root.querySelectorAll('*')].filter((element) =>
        [getComputedStyle(element).transitionDuration, getComputedStyle(element).animationDuration].some((value) =>
          value.split(',').some((part) => Number.parseFloat(part.trim()) > 0),
        ),
      ).length,
      rowTransition: rows.reduce((maximum, element) => {
        const durations = getComputedStyle(element)
          .transitionDuration.split(',')
          .map((value) => Number.parseFloat(value.trim()));
        return durations.reduce((current, value) => (Number.isFinite(value) ? Math.max(current, value) : current), maximum);
      }, 0),
      detailAnimation: details.reduce((maximum, element) => {
        const durations = getComputedStyle(element)
          .animationDuration.split(',')
          .map((value) => Number.parseFloat(value.trim()));
        return durations.reduce((current, value) => (Number.isFinite(value) ? Math.max(current, value) : current), maximum);
      }, 0),
      controls: {
        rows: rows.length,
        choices: root.querySelectorAll('[data-service-choice]').length,
        details: details.length,
        fetchMode: root.querySelectorAll(fetchModeSelector).length,
        fetchPolicy: root.querySelectorAll('[data-card="quick"] [data-fetch-policy]').length,
        searchTabs: root.querySelectorAll('[data-field="searchMode"] [role="tab"]').length,
        advancedToggle: root.querySelectorAll('.dshws-global-advanced-toggle').length,
        advancedBody: root.querySelectorAll('.dshws-global-advanced-body').length,
      },
    };
  }, FETCH_MODE_TRIGGER);
}

function motionControlsPresent(report: MotionReport): boolean {
  return (
    report.rootPresent &&
    report.controls.rows > 0 &&
    report.controls.choices > 0 &&
    report.controls.details > 0 &&
    report.controls.fetchMode > 0 &&
    report.controls.fetchPolicy > 0 &&
    report.controls.searchTabs > 0 &&
    report.controls.advancedToggle > 0 &&
    report.controls.advancedBody > 0
  );
}

function normalMotionOk(report: MotionReport): boolean {
  return motionControlsPresent(report) && report.rowTransition > 0 && report.detailAnimation > 0;
}

function reducedMotionOk(report: MotionReport): boolean {
  return motionControlsPresent(report) && report.moving === 0;
}

async function hoverVisualSampleOf(page: Page, selector: string): Promise<HoverVisualSample> {
  return page
    .locator(selector)
    .first()
    .evaluate((element: BrowserElement): HoverVisualSample => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        backgroundColor: style.backgroundColor,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        runningAnimations: element.getAnimations({ subtree: true }).filter((animation) => animation.playState === 'running').length,
      };
    });
}

async function nextAnimationFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      }),
  );
}

const ADVANCED_TAB_LABELS = { search: '搜索选项', fetch: '阅读选项', routing: '来源顺序与重试' };

async function openCard(page: Page, card: keyof typeof ADVANCED_TAB_LABELS): Promise<void> {
  const label = ADVANCED_TAB_LABELS[card];
  const scoped = page.locator('[data-advanced-tabs]').first().getByRole('tab', { name: label, exact: true }).first();
  const tab = (await scoped.count()) > 0 ? scoped : page.getByRole('tab', { name: label, exact: true }).first();
  const tabActive = async () => (await tab.getAttribute('aria-selected').catch(() => '')) === 'true';
  if (!(await tabActive())) {
    await tab.scrollIntoViewIfNeeded().catch(() => undefined);
    await tab.click();
  }
  await page.waitForFunction(
    ([id, tabLabel]) => {
      const current = [...document.querySelectorAll('[role="tab"]')].find((tab) => (tab.textContent ?? '').trim() === tabLabel);
      const panel = document.querySelector(`#dsh-reach-advanced-panel-${id}`) ?? document.querySelector(`[data-advanced-panel="${id}"]`);
      return (
        current?.getAttribute('aria-selected') === 'true' &&
        panel !== null &&
        panel.getAttribute('data-card') === id &&
        document.querySelectorAll('#dsh-reach-advanced [data-card]').length === 1 &&
        !panel.hasAttribute('inert') &&
        panel.getBoundingClientRect().height > 0
      );
    },
    [card, label],
  );
  await ensureVisible(page, `#dsh-reach-advanced-panel-${card}`);
}

async function openGroup(page: Page, card: keyof typeof ADVANCED_TAB_LABELS): Promise<void> {
  await openCard(page, card);
  await ensureVisible(page, `#dsh-reach-advanced-panel-${card}`);
}

async function setSearchMode(page: Page, modeId: string, label: string): Promise<void> {
  const tabs = page.locator('[data-field="searchMode"] [role="tab"]');
  const count = await tabs.count();
  let target = -1;
  for (let index = 0; index < count; index += 1) {
    const controls = (await tabs.nth(index).getAttribute('aria-controls')) ?? '';
    if (controls.includes(modeId)) target = index;
  }
  if (target < 0) {
    await page.locator('[data-field="searchMode"] [role="tab"]').filter({ hasText: label }).first().click();
    return;
  }
  if ((await tabs.nth(target).getAttribute('aria-selected')) === 'true') return;
  await tabs.nth(target).click();
  await page.waitForFunction((id) => {
    const found = [...document.querySelectorAll('[data-field="searchMode"] [role="tab"]')].find((tab) =>
      (tab.getAttribute('aria-controls') ?? '').includes(id),
    );
    return found?.getAttribute('aria-selected') === 'true';
  }, modeId);
}

async function setFetchMode(page: Page, label: string): Promise<void> {
  const field = page.locator('[data-field="fetchMode"]');
  const current = async () =>
    field.evaluate(
      (root: BrowserElement) =>
        [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() !== '')?.textContent?.trim() ?? '',
    );
  const now = await current();
  if (now === label) return;
  const trigger = field.getByRole('button', { name: now, exact: true });
  await trigger.scrollIntoViewIfNeeded().catch(() => undefined);
  await trigger.click();
  await page
    .getByRole('menuitem', { name: label, exact: true })
    .first()
    .click()
    .catch(async () => {
      await page.locator('[role="menuitem"], [role="menuitemradio"], [role="option"]').filter({ hasText: label }).first().click();
    });
  await page.waitForFunction(
    (want) =>
      [...document.querySelectorAll('[data-field="fetchMode"] button')]
        .find((b) => (b.textContent ?? '').trim() !== '')
        ?.textContent?.trim() === want,
    label,
  );
}

async function expandField(page: Page, field: string): Promise<void> {
  const input = page.locator(`[data-field="${field}"] input`).first();
  if (await input.isVisible().catch(() => false)) return;
  if (field === 'fastMaxFallbacks' || field === 'fastPrimaryProvider') {
    await setSearchMode(page, 'fast', '快速');
    await openGlobalAdvanced(page);
    await openCard(page, 'search');
    await openGroup(page, 'search');
    await page.waitForFunction(() => {
      const input = document.querySelector('[data-field="fastMaxFallbacks"] input');
      const panel = document.querySelector('#dsh-reach-advanced-panel-search') ?? document.querySelector('[data-advanced-panel="search"]');
      return (
        input !== null &&
        !input.closest('[inert]') &&
        panel !== null &&
        !panel.hasAttribute('inert') &&
        input.getBoundingClientRect().height > 0
      );
    });
  }
  await input.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(300);
}

async function fillField(page: Page, field: string, value: string): Promise<void> {
  await expandField(page, field);
  let input = page.locator(`[data-field="${field}"] input`).first();
  if (field === 'requestTimeoutMs') {
    await openGlobalAdvanced(page);
    await openCard(page, 'routing');
    await openGroup(page, 'routing');
    await expandField(page, field);
    input = page.locator(`[data-field="${field}"] input`).first();
  }
  await input.waitFor({ state: 'visible' });
  await input.fill(value);
}

async function selectedTabIndex(page: Page, field: string): Promise<number> {
  return page.evaluate((name: string) => {
    const tabs = [...document.querySelectorAll(`[data-field="${name}"] [role="tab"]`)];
    return tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
  }, field);
}

async function toggleService(page: Page, id: string): Promise<void> {
  await page.locator(`[data-service-choice="${id}"]`).first().click();
  await page.locator(`[data-service-detail="${id}"]`).first().waitFor({ state: 'visible' });
  await page.waitForFunction(
    (serviceId) => document.querySelector(`[data-service-choice="${serviceId}"]`)?.getAttribute('aria-pressed') === 'true',
    id,
  );
}

async function currentSearchModeId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const tab = document.querySelector('[data-field="searchMode"] [role="tab"][aria-selected="true"]');
    const controls = (tab?.getAttribute('aria-controls') ?? '').replace(/-panel$/u, '');
    return controls.split('-').at(-1) ?? '';
  });
}

async function intentRoutingValue(page: Page): Promise<string> {
  await openGlobalAdvanced(page);
  await openCard(page, 'search');
  const control = page.locator(INTENT_ROUTING_SWITCH).first();
  await control.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {
    throw new Error(`意图路由开关不可见：${INTENT_ROUTING_SWITCH}`);
  });
  await control.scrollIntoViewIfNeeded().catch(() => undefined);
  return (await control.getAttribute('aria-checked')) ?? '';
}

async function setIntentRouting(page: Page, expected: string): Promise<void> {
  await openGlobalAdvanced(page);
  await openCard(page, 'search');
  const control = page.locator(INTENT_ROUTING_SWITCH).first();
  await control.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {
    throw new Error(`意图路由开关不可见：${INTENT_ROUTING_SWITCH}`);
  });
  await control.scrollIntoViewIfNeeded().catch(() => undefined);
  if ((await control.getAttribute('aria-checked')) === expected) return;
  await control.click();
  await page.waitForFunction(({ selector, want }) => document.querySelector(selector)?.getAttribute('aria-checked') === want, {
    selector: INTENT_ROUTING_SWITCH,
    want: expected,
  });
}

async function anysearchEnabledValue(page: Page): Promise<string> {
  const control = page.locator(ANYSEARCH_SWITCH).first();
  await control.waitFor({ state: 'attached', timeout: 5000 }).catch(() => {
    throw new Error(`AnySearch 服务开关不存在：${ANYSEARCH_SWITCH}`);
  });
  return (await control.getAttribute('aria-checked')) ?? '';
}

async function setAnysearchEnabled(page: Page, expected: string): Promise<void> {
  if (expected !== 'true' && expected !== 'false') {
    throw new Error(`无法恢复 anysearchEnabled：记录值无效 ${JSON.stringify(expected)}`);
  }
  const control = page.locator(ANYSEARCH_SWITCH).first();
  await control.waitFor({ state: 'attached', timeout: 5000 }).catch(() => {
    throw new Error(`AnySearch 服务开关不存在：${ANYSEARCH_SWITCH}`);
  });
  if ((await control.getAttribute('aria-checked')) === expected) return;
  await control.scrollIntoViewIfNeeded().catch(() => undefined);
  await control.click();
  await page.waitForFunction(
    ({ selector, want }) => document.querySelector(selector)?.getAttribute('aria-checked') === want,
    { selector: ANYSEARCH_SWITCH, want: expected },
    { timeout: 5000 },
  );
}

async function fieldValue(page: Page, field: string): Promise<string> {
  const input = page.locator(`[data-field="${field}"] input`).first();
  await input.waitFor({ state: 'attached', timeout: 5000 });
  return input.evaluate((element: BrowserElement) => element.value);
}

async function ensureServiceAdvancedPanel(page: Page, id: string): Promise<void> {
  await toggleService(page, id);
  const toggle = page.locator(`[data-service-advanced-toggle="${id}"]`).first();
  if ((await toggle.getAttribute('aria-expanded').catch(() => '')) !== 'true') {
    await toggle.scrollIntoViewIfNeeded().catch(() => undefined);
    await toggle.click();
    await page.waitForFunction(
      (serviceId) => document.querySelector(`[data-service-advanced-toggle="${serviceId}"]`)?.getAttribute('aria-expanded') === 'true',
      id,
    );
  }
  await page.waitForFunction((serviceId) => {
    const panel = document.querySelector(`[data-service-advanced-panel="${serviceId}"]`);
    return panel !== null && panel.getAttribute('data-open') === 'true' && !panel.hasAttribute('inert');
  }, id);
}

async function captureUiSettings(page: Page): Promise<UiSettingsSnapshot> {
  const searchMode = await currentSearchModeId(page);
  const anysearchEnabled = await anysearchEnabledValue(page);
  await openGlobalAdvanced(page);
  await openCard(page, 'search');
  await openGroup(page, 'search');
  const fastMaxFallbacks = await fieldValue(page, 'fastMaxFallbacks');
  const intentRouting = await intentRoutingValue(page);
  await openCard(page, 'routing');
  await openGroup(page, 'routing');
  const requestTimeoutMs = await fieldValue(page, 'requestTimeoutMs');
  await ensureServiceAdvancedPanel(page, 'keenable');
  const keenableApiKeyEnv = await fieldValue(page, 'keenableApiKeyEnv');
  const keenableKeyCount = await page.locator('[data-key-block="keenable"] .dshws-key-saved').count();
  return {
    searchMode,
    fastMaxFallbacks,
    requestTimeoutMs,
    intentRouting,
    anysearchEnabled,
    keenableApiKeyEnv,
    keenableKeyCount,
  };
}

async function setKeenableCredentialRef(page: Page, ref: string): Promise<void> {
  await ensureServiceAdvancedPanel(page, 'keenable');
  const input = page.locator('[data-field="keenableApiKeyEnv"] input').first();
  await input.waitFor({ state: 'visible', timeout: 5000 });
  if ((await input.inputValue()) === ref) return;
  await input.fill(ref);
  await page.waitForFunction((value) => document.querySelector('[data-field="keenableApiKeyEnv"] input')?.value === value, ref, {
    timeout: 5000,
  });
  await clickSave(page);
}

async function clearKeenableCredentials(page: Page): Promise<boolean> {
  await ensureServiceAdvancedPanel(page, 'keenable');
  const block = page.locator('[data-key-block="keenable"]').first();
  const clearButton = block.getByRole('button', { name: /^(标记清除|Mark for clearing)$/u }).first();
  let clicked = false;
  if ((await clearButton.count()) > 0 && (await clearButton.isVisible().catch(() => false))) {
    await clearButton.click();
    await clickSave(page);
    clicked = true;
  }
  await page.waitForFunction(
    () => {
      const keyBlock = document.querySelector('[data-key-block="keenable"]');
      return keyBlock !== null && keyBlock.querySelectorAll('.dshws-key-saved').length === 0;
    },
    undefined,
    { timeout: 5000 },
  );
  return clicked;
}

async function restorePluginSettings(page: Page, snapshot: UiSettingsSnapshot): Promise<void> {
  if (!['auto', 'fast', 'quality'].includes(snapshot.searchMode)) {
    throw new Error(`无法恢复 searchMode：记录值无效 ${JSON.stringify(snapshot.searchMode)}`);
  }
  if (snapshot.intentRouting !== 'true' && snapshot.intentRouting !== 'false') {
    throw new Error(`无法恢复 intentRouting：记录值无效 ${JSON.stringify(snapshot.intentRouting)}`);
  }
  if (snapshot.anysearchEnabled !== 'true' && snapshot.anysearchEnabled !== 'false') {
    throw new Error(`无法恢复 anysearchEnabled：记录值无效 ${JSON.stringify(snapshot.anysearchEnabled)}`);
  }
  const current = await captureUiSettings(page);
  let changed = false;
  if (current.fastMaxFallbacks !== snapshot.fastMaxFallbacks) {
    if ((await currentSearchModeId(page)) !== 'fast') await setSearchMode(page, 'fast', 'fast');
    await fillField(page, 'fastMaxFallbacks', snapshot.fastMaxFallbacks);
    changed = true;
  }
  if (current.requestTimeoutMs !== snapshot.requestTimeoutMs) {
    await fillField(page, 'requestTimeoutMs', snapshot.requestTimeoutMs);
    changed = true;
  }
  if (current.intentRouting !== snapshot.intentRouting) {
    await setIntentRouting(page, snapshot.intentRouting);
    changed = true;
  }
  if (current.anysearchEnabled !== snapshot.anysearchEnabled) {
    await setAnysearchEnabled(page, snapshot.anysearchEnabled);
    changed = true;
  }
  if ((await currentSearchModeId(page)) !== snapshot.searchMode) {
    await setSearchMode(page, snapshot.searchMode, snapshot.searchMode);
    changed = true;
  }
  if (changed) await clickSave(page);
  await page.waitForFunction(() => document.querySelectorAll('[data-save-failure]').length === 0, undefined, { timeout: 5000 });
}

async function verifyRestoredSettings(page: Page, snapshot: UiSettingsSnapshot): Promise<void> {
  const failures: string[] = [];
  const searchMode = await currentSearchModeId(page);
  await openGlobalAdvanced(page);
  await openCard(page, 'search');
  await openGroup(page, 'search');
  const fastMaxFallbacks = await fieldValue(page, 'fastMaxFallbacks');
  const intentRouting = await intentRoutingValue(page);
  const anysearchEnabled = await anysearchEnabledValue(page);
  await openCard(page, 'routing');
  await openGroup(page, 'routing');
  const requestTimeoutMs = await fieldValue(page, 'requestTimeoutMs');
  await ensureServiceAdvancedPanel(page, 'keenable');
  const keenableApiKeyEnv = await fieldValue(page, 'keenableApiKeyEnv');
  if (snapshot.keenableKeyCount > 0) {
    await page
      .waitForFunction(
        (expected) => document.querySelectorAll('[data-key-block="keenable"] .dshws-key-saved').length === expected,
        snapshot.keenableKeyCount,
        { timeout: 5000 },
      )
      .catch(() => undefined);
  }
  const keenableKeyCount = await page.locator('[data-key-block="keenable"] .dshws-key-saved').count();
  if (searchMode !== snapshot.searchMode) failures.push(`searchMode expected=${snapshot.searchMode} actual=${searchMode}`);
  if (intentRouting !== snapshot.intentRouting) {
    failures.push(`intentRouting expected=${snapshot.intentRouting} actual=${intentRouting}`);
  }
  if (anysearchEnabled !== snapshot.anysearchEnabled) {
    failures.push(`anysearchEnabled expected=${snapshot.anysearchEnabled} actual=${anysearchEnabled}`);
  }
  if (fastMaxFallbacks !== snapshot.fastMaxFallbacks) {
    failures.push(`fastMaxFallbacks expected=${snapshot.fastMaxFallbacks} actual=${fastMaxFallbacks}`);
  }
  if (requestTimeoutMs !== snapshot.requestTimeoutMs) {
    failures.push(`requestTimeoutMs expected=${snapshot.requestTimeoutMs} actual=${requestTimeoutMs}`);
  }
  if (keenableApiKeyEnv !== snapshot.keenableApiKeyEnv) failures.push('keenableApiKeyEnv mismatch after cleanup');
  if (keenableKeyCount !== snapshot.keenableKeyCount) {
    failures.push(`keenable configured key count expected=${snapshot.keenableKeyCount} actual=${keenableKeyCount}`);
  }
  const saveFailures = await page.locator('[data-save-failure]').count();
  if (saveFailures !== 0) failures.push(`save failures remaining=${saveFailures}`);
  if (failures.length > 0) throw new Error(`清理后读回不一致：${failures.join('；')}`);
}

async function cleanupUiRun(browser: Browser, snapshot: UiSettingsSnapshot, tempCredentialRef: string | undefined): Promise<void> {
  const context = await createSettingsContext(browser, { locale: 'zh-CN' });
  try {
    const page = await context.newPage();
    await gotoLogin(page);
    await enterSettings(page);
    const errors: string[] = [];
    const language = await page.evaluate(() => document.querySelector('html')?.getAttribute('lang') ?? '');
    if (language === 'en') {
      try {
        await switchHostLanguage(page, 'zh');
        await reenter(page);
      } catch (error) {
        errors.push(`语言恢复失败：${safeMessage(error)}`);
      }
    }
    let tempKeysCleared = false;
    if (tempCredentialRef !== undefined) {
      try {
        await ensureServiceAdvancedPanel(page, 'keenable');
        const currentRef = await fieldValue(page, 'keenableApiKeyEnv');
        if (currentRef === tempCredentialRef) tempKeysCleared = await clearKeenableCredentials(page);
        if (currentRef === tempCredentialRef || currentRef !== snapshot.keenableApiKeyEnv) {
          await setKeenableCredentialRef(page, snapshot.keenableApiKeyEnv);
        }
      } catch (error) {
        errors.push(`凭据恢复失败：${safeMessage(error)}`);
        try {
          await setKeenableCredentialRef(page, snapshot.keenableApiKeyEnv);
        } catch (restoreError) {
          errors.push(`凭据引用恢复失败：${safeMessage(restoreError)}`);
        }
      }
    }
    try {
      await restorePluginSettings(page, snapshot);
    } catch (error) {
      errors.push(`设置恢复失败：${safeMessage(error)}`);
    }
    if (errors.length === 0) {
      try {
        await reenter(page);
        await verifyRestoredSettings(page, snapshot);
      } catch (error) {
        errors.push(`恢复读回失败：${safeMessage(error)}`);
      }
    }
    if (errors.length > 0) throw new Error(errors.join('；'));
    console.log(
      `清理恢复：临时凭据${tempCredentialRef === undefined ? '未写入' : tempKeysCleared ? '已清空' : '无需清空'}，设置与 AnySearch 服务开关已读回`,
    );
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function screenshot(page: Page, name: string): Promise<void> {
  try {
    await page.screenshot({ path: join(artifactDir, name), fullPage: true });
  } catch {
    return;
  }
}

const results: boolean[] = [];
let settingsSnapshot: UiSettingsSnapshot | undefined;
let tempCredentialRef: string | undefined;
let cleanupPassed = true;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
  const context = await createSettingsContext(browser, { locale: 'zh-CN' });
  context.setDefaultTimeout(30_000);
  const page = await context.newPage();
  await gotoLogin(page);
  await enterSettings(page);
  const originalSettings = await captureUiSettings(page);
  settingsSnapshot = originalSettings;
  console.log(
    `初始设置已记录：searchMode=${originalSettings.searchMode}，fastMaxFallbacks=${originalSettings.fastMaxFallbacks}，requestTimeoutMs=${originalSettings.requestTimeoutMs}，intentRouting=${originalSettings.intentRouting}，anysearchEnabled=${originalSettings.anysearchEnabled}，keenableApiKeyEnv 已记录`,
  );
  if (originalSettings.fastMaxFallbacks !== '5') {
    console.log(`检测到用户旧值 fastMaxFallbacks=${originalSettings.fastMaxFallbacks}，临时使用基线 5，结束后恢复原值`);
  }
  await reenter(page);

  const behaviorContext = await createSettingsContext(browser, {
    locale: 'zh-CN',
    viewport: { width: 1728, height: 980 },
    reducedMotion: 'reduce',
  });
  const runBehaviorGroup = async (label: string, file: string, run: (page: Page) => Promise<UiBehaviorCheckResult>): Promise<void> => {
    let current: Page | undefined;
    try {
      current = await behaviorContext.newPage();
      const active = current;
      await gotoLogin(active);
      await enterSettings(active);
      await runSmokeGroup(active, label, file, async () => (await run(active)).passed);
    } catch (error) {
      results.push(false);
      console.log(`${label}：失败（${safeMessage(error)}）`);
      if (current !== undefined) await screenshot(current, file);
    } finally {
      await closeQuietly(current);
    }
  };
  try {
    await runBehaviorGroup('丑 抓取模式菜单可点击', 'ui-smoke-fail-l.png', checkFetchModeMenuAccess);
    await runBehaviorGroup('寅 可见控件与保存栏', 'ui-smoke-fail-m.png', checkVisibleControlsAndSaveBar);
    await runBehaviorGroup('卯 隐藏字段与收起状态', 'ui-smoke-fail-n.png', checkHiddenFieldConsistency);
  } finally {
    await behaviorContext.close().catch(() => undefined);
  }

  const smokeA = async () => {
    const surface = await page.evaluate((fetchModeSelector) => {
      const pageElement = document.querySelector('.dshws-page');
      if (pageElement === null) throw new Error('settings page element is missing');
      return {
        settings: document.querySelectorAll('[data-page="settings"]').length,
        busy: document.querySelector('[data-page="settings"]')?.getAttribute('aria-busy'),
        backends: [...document.querySelectorAll('[data-service-choice]')].map((element) => element.getAttribute('data-service-choice')),
        enabledCount: Number.parseInt((document.querySelector('[data-enabled-count]')?.textContent ?? '').match(/\d+/u)?.[0] ?? '', 10),
        enabledRows: [...document.querySelectorAll('[data-service-row] [role="switch"]')].filter(
          (element) => element.getAttribute('aria-checked') === 'true',
        ).length,
        pressedChoices: document.querySelectorAll('[data-service-choice][aria-pressed="true"]').length,
        modeTabs: [...document.querySelectorAll('[data-field="searchMode"] [role="tab"]')].map((element) =>
          (element.getAttribute('aria-controls') ?? '')
            .replace(/-panel$/u, '')
            .split('-')
            .at(-1),
        ),
        selectedModes: document.querySelectorAll('[data-field="searchMode"] [role="tab"][aria-selected="true"]').length,
        quickFetchFields: document.querySelectorAll('[data-card="quick"] [data-field="fetchMode"]').length,
        quickFetchTriggers: document.querySelectorAll(fetchModeSelector).length,
        quickFetchPolicy: document.querySelectorAll('[data-card="quick"] [data-fetch-policy]').length,
        quickIntentRouting: document.querySelectorAll('[data-card="quick"] [data-field="intentRouting"]').length,
        advancedIntentRouting: document.querySelectorAll('#dsh-reach-advanced-panel-search [data-field="intentRouting"] [role="switch"]')
          .length,
        legacyCloudFields: document.querySelectorAll('[data-field="cloudFetchEnabled"]').length,
        legacyCloudSwitches: document.querySelectorAll('[data-field="cloudFetchEnabled"] [role="switch"]').length,
        pageColor: getComputedStyle(pageElement).color,
      };
    }, FETCH_MODE_TRIGGER);
    const required = ['zhihu', 'anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'http'];
    const retired = ['aihot', 'bing', 'github', 'bilibili', 'siliconflow'];
    const missing = required.filter((id) => !surface.backends.includes(id));
    const stale = retired.filter((id) => surface.backends.includes(id));
    const fetchPolicy = await inspectFetchPolicy(page);
    const fetchPolicyPassed = fetchPolicyReadable(fetchPolicy);
    const hostProbe = await context.newPage();
    let hostUnpolluted = false;
    let themeAdapted = false;
    let normalMotionPassed = false;
    let reducedMotionPassed = false;
    let hoverChanges = false;
    let hoverLayoutStable = false;
    let focusRingVisible = false;
    let languageSwitchPassed = false;
    let languageDetail: Record<string, unknown> = {};
    let advancedArrowPassed = false;
    let advancedArrowFailures: readonly string[] = [];
    let advancedArrowObservation: Record<string, unknown> = {};
    let reducedArrowPassed = false;
    let reducedArrowFailures: readonly string[] = [];
    let reducedArrowObservation: Record<string, unknown> = {};
    try {
      await gotoLogin(hostProbe);
      await dismissGuide(hostProbe, false);
      const hostStyleOf = () =>
        hostProbe.evaluate(() => {
          const host = document.querySelector('button[aria-label="插件"], button[aria-label="Plugins"]');
          if (host === null) return null;
          const style = getComputedStyle(host);
          return [style.backgroundColor, style.color, style.fontWeight, style.boxSizing].join('|');
        });
      const hostBefore = await hostStyleOf();
      await enterSettings(hostProbe);
      hostUnpolluted = hostBefore !== null && hostBefore === (await hostStyleOf());
      normalMotionPassed = normalMotionOk(await motionReportOf(page));
      try {
        const advancedArrow = await checkAdvancedToggleLayout(page, 'animated');
        advancedArrowPassed = advancedArrow.passed;
        advancedArrowFailures = advancedArrow.failures;
        advancedArrowObservation = advancedArrow.observation;
      } catch (error) {
        advancedArrowFailures = [safeMessage(error)];
      }
      const darkContext = await createSettingsContext(browser, { locale: 'zh-CN', colorScheme: 'dark', reducedMotion: 'reduce' });
      try {
        const darkPage = await darkContext.newPage();
        await gotoLogin(darkPage);
        await enterSettings(darkPage);
        try {
          const reducedArrow = await checkAdvancedToggleLayout(darkPage, 'reduced');
          reducedArrowPassed = reducedArrow.passed;
          reducedArrowFailures = reducedArrow.failures;
          reducedArrowObservation = reducedArrow.observation;
        } catch (error) {
          reducedArrowFailures = [safeMessage(error)];
        }
        themeAdapted = await darkPage.evaluate((lightColor: string) => {
          const pageElement = document.querySelector('.dshws-page');
          if (pageElement === null) throw new Error('settings page element is missing');
          return getComputedStyle(pageElement).color !== lightColor;
        }, surface.pageColor);
        await openGlobalAdvanced(darkPage);
        reducedMotionPassed = reducedMotionOk(await motionReportOf(darkPage));
      } finally {
        await darkContext.close();
      }
      const disclosure = page.locator('[data-service-choice]').first();
      await disclosure.waitFor({ state: 'visible' });
      await disclosure.scrollIntoViewIfNeeded();
      await nextAnimationFrame(page);
      await nextAnimationFrame(page);
      const resting = await hoverVisualSampleOf(page, '[data-service-choice]');
      await disclosure.hover();
      const hoverTransition = await measureHoverTransition(
        resting,
        () => hoverVisualSampleOf(page, '[data-service-choice]'),
        () => nextAnimationFrame(page),
      );
      hoverChanges = hoverTransition.changed;
      hoverLayoutStable = hoverTransition.layoutStable;
      await disclosure.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      focusRingVisible = await disclosure.evaluate(
        (element: BrowserElement) => document.activeElement === element && getComputedStyle(element).outlineStyle === 'solid',
      );
      try {
        const englishSwitch = await switchHostLanguage(hostProbe, 'en');
        await gotoLogin(hostProbe);
        await enterSettings(hostProbe);
        const englishReadback = await hostLanguageState(hostProbe);
        const chineseSwitch = await switchHostLanguage(hostProbe, 'zh');
        await gotoLogin(hostProbe);
        await enterSettings(hostProbe);
        const chineseReadback = await hostLanguageState(hostProbe);
        await page.waitForFunction(
          (quickTitle) =>
            document.querySelector('html')?.getAttribute('lang') === 'zh-CN' &&
            document.querySelector('[data-card="quick"]')?.getAttribute('aria-label') === quickTitle,
          HOST_LANGUAGE_COPY.zh.quickTitle,
          { timeout: 5000 },
        );
        languageDetail = { englishSwitch, englishReadback, chineseSwitch, chineseReadback };
        languageSwitchPassed =
          englishSwitch.before.lang === HOST_LANGUAGE_COPY.zh.htmlLang &&
          englishSwitch.after.lang === HOST_LANGUAGE_COPY.en.htmlLang &&
          matchesLanguageCopy(englishReadback, HOST_LANGUAGE_COPY.en) &&
          chineseSwitch.before.lang === HOST_LANGUAGE_COPY.en.htmlLang &&
          chineseSwitch.after.lang === HOST_LANGUAGE_COPY.zh.htmlLang &&
          matchesLanguageCopy(chineseReadback, HOST_LANGUAGE_COPY.zh);
      } catch (error) {
        languageDetail = { error: safeMessage(error) };
        await screenshot(hostProbe, 'ui-smoke-fail-language.png');
      }
    } finally {
      try {
        const language = await hostProbe.evaluate(() => document.querySelector('html')?.getAttribute('lang') ?? '').catch(() => '');
        if (language === 'en') {
          await hostProbe.keyboard.press('Escape').catch(() => undefined);
          await hostProbe.keyboard.press('Escape').catch(() => undefined);
          await switchHostLanguage(hostProbe, 'zh').catch(() => undefined);
        }
      } finally {
        await closeQuietly(hostProbe);
      }
    }
    let forcedColorsPassed = false;
    let forcedColorsFailures: readonly string[] = [];
    const forcedContext = await createSettingsContext(browser, {
      locale: 'zh-CN',
      forcedColors: 'active',
      reducedMotion: 'reduce',
    });
    try {
      const forcedPage = await forcedContext.newPage();
      await gotoLogin(forcedPage);
      await enterSettings(forcedPage);
      const forcedResult = await checkForcedColorsHost(forcedPage);
      forcedColorsPassed = forcedResult.passed;
      forcedColorsFailures = forcedResult.failures;
      const resolved = await forcedPage.evaluate(() => {
        const root = document.querySelector('[data-page="settings"]');
        const selectedService = root?.querySelector('.dshws-service-row-selected .dshws-service-select') ?? null;
        const selectedTab = root?.querySelector('[data-field="searchMode"] [role="tab"][aria-selected="true"]') ?? null;
        if (root === null || selectedService === null || selectedTab === null) return null;
        return {
          media: window.matchMedia('(forced-colors: active)').matches,
          rootBackground: getComputedStyle(root).backgroundColor,
          serviceBackground: getComputedStyle(selectedService).backgroundColor,
          serviceMarker: getComputedStyle(selectedService, '::before').backgroundColor,
          tabMarker: getComputedStyle(selectedTab, '::after').backgroundColor,
        };
      });
      await forcedPage.emulateMedia({ forcedColors: 'none' });
      const withoutForced = await forcedPage.evaluate(() => window.matchMedia('(forced-colors: active)').matches);
      await forcedPage.emulateMedia({ forcedColors: 'active' });
      const restored = await forcedPage.evaluate(() => window.matchMedia('(forced-colors: active)').matches);
      const browserColorFailures: string[] = [];
      if (resolved === null) {
        browserColorFailures.push('forced-colors resolved probe elements are missing');
      } else {
        if (!resolved.media) browserColorFailures.push('forced-colors media is inactive during resolved color probe');
        if (cssColorAlpha(resolved.rootBackground) === null) {
          browserColorFailures.push(`settings root background is unresolved under forced colors: ${resolved.rootBackground}`);
        }
        if (!isTransparentCssColor(resolved.serviceBackground) || hasVisibleCssColor(resolved.serviceBackground)) {
          browserColorFailures.push(`selected service background must resolve transparent: ${resolved.serviceBackground}`);
        }
        if (!hasVisibleCssColor(resolved.serviceMarker) || cssColorAlpha(resolved.serviceMarker) !== 1) {
          browserColorFailures.push(`selected service marker must be opaque and visible: ${resolved.serviceMarker}`);
        }
        if (!hasVisibleCssColor(resolved.tabMarker) || cssColorAlpha(resolved.tabMarker) !== 1) {
          browserColorFailures.push(`selected tab marker must be opaque and visible: ${resolved.tabMarker}`);
        }
      }
      if (withoutForced) browserColorFailures.push('forced-colors media stayed active after emulating none');
      if (!restored) browserColorFailures.push('forced-colors media did not restore after re-enabling');
      const browserColorCheckPassed = browserColorFailures.length === 0;
      if (!forcedColorsPassed) await screenshot(forcedPage, 'ui-smoke-fail-forced-colors.png');
      if (!browserColorCheckPassed) {
        forcedColorsFailures = [...forcedColorsFailures, ...browserColorFailures];
      }
      forcedColorsPassed = forcedColorsPassed && browserColorCheckPassed;
    } catch (error) {
      forcedColorsFailures = [safeMessage(error)];
    } finally {
      await forcedContext.close().catch(() => undefined);
    }
    console.log(
      evidence(
        '甲 样式与主题',
        hostUnpolluted ? 1 : 0,
        themeAdapted ? 1 : 0,
        reducedMotionPassed ? 1 : 0,
        `悬停背景变化=${hoverChanges}，悬停布局稳定=${hoverLayoutStable}，键盘焦点环=${focusRingVisible}，普通动效=${normalMotionPassed}，减少动效=${reducedMotionPassed}，均为真才通过`,
      ),
    );
    console.log(
      evidence(
        '甲 强制色彩与双语',
        forcedColorsPassed ? 1 : 0,
        languageSwitchPassed ? 1 : 0,
        0,
        'forced-colors:active 标记/边框/焦点环=1，中英切换及重载读回=1，均为真才通过',
      ),
    );
    console.log(
      evidence(
        '甲 高级箭头展开',
        advancedArrowPassed ? 1 : 0,
        reducedArrowPassed ? 1 : 0,
        typeof advancedArrowObservation.rotationDegrees === 'number' ? advancedArrowObservation.rotationDegrees : 0,
        '真实箭头动画停在约 45° 时 root.scrollWidth<=clientWidth 且箭头矩形在 root 内，减少动效无运行中箭头动画且不溢出',
      ),
    );
    if (forcedColorsFailures.length > 0) console.log('强制色彩诊断', forcedColorsFailures.join(' | '));
    if (!languageSwitchPassed) console.log('双语诊断', JSON.stringify(languageDetail));
    if (advancedArrowFailures.length > 0) {
      console.log('高级箭头诊断', advancedArrowFailures.join(' | '), JSON.stringify(advancedArrowObservation));
    }
    if (reducedArrowFailures.length > 0) {
      console.log('减少动效箭头诊断', reducedArrowFailures.join(' | '), JSON.stringify(reducedArrowObservation));
    }
    if (!fetchPolicyPassed) console.log('抓取范围诊断', JSON.stringify(fetchPolicy));
    const passed =
      surface.settings === 1 &&
      surface.busy !== 'true' &&
      missing.length === 0 &&
      stale.length === 0 &&
      surface.modeTabs.slice().sort().join() === 'auto,fast,quality' &&
      surface.selectedModes === 1 &&
      surface.quickFetchFields === 1 &&
      surface.quickFetchTriggers === 1 &&
      surface.quickFetchPolicy === 1 &&
      surface.quickIntentRouting === 0 &&
      surface.advancedIntentRouting === 1 &&
      surface.legacyCloudFields === 0 &&
      surface.legacyCloudSwitches === 0 &&
      fetchPolicyPassed &&
      surface.enabledCount === surface.enabledRows &&
      surface.pressedChoices === 1 &&
      hostUnpolluted &&
      themeAdapted &&
      normalMotionPassed &&
      reducedMotionPassed &&
      hoverChanges &&
      hoverLayoutStable &&
      focusRingVisible &&
      forcedColorsPassed &&
      languageSwitchPassed &&
      advancedArrowPassed &&
      reducedArrowPassed;
    console.log(
      evidence(
        '甲 设置页契约',
        surface.settings,
        missing.length,
        stale.length,
        '设置区=1，所需服务齐全，退役服务=0，三段模式与抓取模式菜单存在，旧云总开关=0，抓取范围说明可读且意图路由位于高级设置',
      ),
    );
    if (!passed) console.log('设置面诊断', JSON.stringify({ surface, fetchPolicy }));
    return passed;
  };
  await runSmokeGroup(page, '甲 设置页挂载', 'ui-smoke-fail-a.png', smokeA);

  const smokeB = async () => {
    const tabs = page.locator('[data-field="searchMode"] [role="tab"]');
    const tabCount = await tabs.count();
    const originalMode = await selectedTabIndex(page, 'searchMode');
    if (tabCount !== 3 || originalMode < 0) {
      throw new Error(`搜索模式标签不完整：count=${tabCount} selected=${originalMode}`);
    }
    const nextMode = (originalMode + 1) % tabCount;
    const serviceSwitch = page.locator(ANYSEARCH_SWITCH).first();
    const originalService = await serviceSwitch.getAttribute('aria-checked');
    if (originalService !== 'true' && originalService !== 'false') {
      throw new Error(`AnySearch 服务开关初始状态无效：${JSON.stringify(originalService)}`);
    }
    const expectedService = originalService === 'true' ? 'false' : 'true';
    const waitMode = (index: number) =>
      page
        .waitForFunction(
          (want) =>
            [...document.querySelectorAll('[data-field="searchMode"] [role="tab"]')].findIndex(
              (tab) => tab.getAttribute('aria-selected') === 'true',
            ) === want,
          index,
          { timeout: 5000 },
        )
        .then(() => true)
        .catch(() => false);
    const waitService = (expected: string) =>
      page
        .waitForFunction(
          ({ selector, want }) => document.querySelector(selector)?.getAttribute('aria-checked') === want,
          { selector: ANYSEARCH_SWITCH, want: expected },
          { timeout: 5000 },
        )
        .then(() => true)
        .catch(() => false);
    await tabs.nth(nextMode).click();
    const modeChanged = await waitMode(nextMode);
    await serviceSwitch.click();
    const serviceChanged = await waitService(expectedService);
    await tabs.nth(originalMode).click();
    await page.locator(ANYSEARCH_SWITCH).first().click();
    const modeRestored = await waitMode(originalMode);
    const serviceRestored = await waitService(originalService);
    const restored = modeRestored && serviceRestored;
    const nonValueHelp = await checkNonValueHelpTypography(page);
    const passed = modeChanged && serviceChanged && restored && nonValueHelp.passed;
    console.log(
      evidence(
        '乙 模式与服务开关状态',
        modeChanged ? 1 : 0,
        serviceChanged ? 1 : 0,
        restored ? 0 : 1,
        '模式与 AnySearch 服务开关均发生可观察变化并恢复，非数值帮助符合面板排版',
      ),
    );
    return passed;
  };
  await runSmokeGroup(page, '乙 模式与服务开关状态', 'ui-smoke-fail-b.png', smokeB);
  await reenter(page);

  let pageB: Page | undefined;
  const smokeC = async () => {
    try {
      if (originalSettings.searchMode !== 'fast' || originalSettings.fastMaxFallbacks !== '5') {
        await setSearchMode(page, 'fast', '快速');
        if (originalSettings.fastMaxFallbacks !== '5') await fillField(page, 'fastMaxFallbacks', '5');
        await clickSave(page);
        await reenter(page);
      }
      await openGlobalAdvanced(page);
      await openCard(page, 'search');
      await openGroup(page, 'search');
      await fillField(page, 'fastMaxFallbacks', '2');
      await page.waitForFunction(() => document.querySelector('[data-field="fastMaxFallbacks"] input')?.value === '2');
      const timeoutDraft = originalSettings.requestTimeoutMs === '46000' ? '47000' : '46000';
      pageB = await context.newPage();
      await gotoLogin(pageB);
      await enterSettings(pageB);
      await setSearchMode(pageB, 'fast', '快速');
      await openGlobalAdvanced(pageB);
      await openCard(pageB, 'search');
      await openGroup(pageB, 'search');
      await pageB.waitForFunction(() => document.querySelector('[data-field="fastMaxFallbacks"] input')?.value === '5');
      await fillField(pageB, 'requestTimeoutMs', timeoutDraft);
      await pageB.waitForFunction(
        (value) => document.querySelector('[data-field="requestTimeoutMs"] input')?.value === value,
        timeoutDraft,
      );
      await openGlobalAdvanced(pageB);
      await openCard(pageB, 'search');
      await openGroup(pageB, 'search');
      await pageB.waitForFunction(() => document.querySelector('[data-field="fastMaxFallbacks"] input')?.value === '5');
      await clickSave(pageB);
      const secondFailure = await pageB.locator('[data-save-failure]').count();
      await waitSaveEnabled(page);
      await page.getByRole('button', { name: /^(保存|Save)$/u, exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll('[data-save-failure]').length >= 1);
      const conflictCount = await page.locator('[data-save-failure]').count();
      const conflictArea = await checkSaveConflictInActionArea(page);
      const conflictUndo = await checkConflictUndoClearsFailure(page);
      await fillField(page, 'fastMaxFallbacks', '3');
      await page.waitForFunction(() => document.querySelectorAll('[data-save-failure]').length === 0);
      const clearedCount = await page.locator('[data-save-failure]').count();
      await clickSave(page);
      const savedFailureCount = await page.locator('[data-save-failure]').count();
      const savedAlertFailureCount = await page.locator('[role="alert"][data-save-failure]').count();
      const saveDisabled = await page.getByRole('button', { name: /^(保存|Save)$/u, exact: true }).isDisabled();
      await reenter(page);
      await expandField(page, 'fastMaxFallbacks');
      const persistedValue = await page.locator('[data-field="fastMaxFallbacks"] input').inputValue();
      const passed =
        secondFailure === 0 &&
        conflictCount === 1 &&
        clearedCount === 0 &&
        conflictArea.passed &&
        conflictUndo.passed &&
        savedFailureCount === 0 &&
        savedAlertFailureCount === 0 &&
        saveDisabled &&
        persistedValue === '3';
      console.log(
        evidence(
          '丙 双页冲突与清零',
          conflictCount,
          clearedCount,
          secondFailure,
          `第二页基线回退=5且保存无横幅、第一页冲突=1、撤销和改后均清零、再次保存后值为 3 且按钮禁用，超时草稿=${timeoutDraft}`,
        ),
      );
      return passed;
    } catch (error) {
      if (pageB !== undefined) await screenshot(pageB, 'ui-smoke-fail-c-second.png');
      throw error;
    } finally {
      await closeQuietly(pageB);
    }
  };
  await runSmokeGroup(page, '丙 双页冲突与清零', 'ui-smoke-fail-c.png', smokeC);
  await reenter(page);

  const smokeD = async () => {
    try {
      let status = 204;
      await page.route('**/dsh-reach/health', async (route) => {
        const payload: unknown = JSON.parse(route.request().postData() ?? '{}');
        const capability = payload !== null && typeof payload === 'object' && 'capability' in payload ? payload.capability : undefined;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            status === 204
              ? { ok: true, capability, latencyMs: 12, statusCode: 204, count: 1 }
              : { ok: false, capability, code: 'WEB_RATE_LIMITED', message: 'HTTP 429 request failed' },
          ),
        });
      });
      await toggleService(page, 'http');
      const probe = page.locator('[data-probe="http:fetch"]');
      await probe.waitFor({ state: 'visible' });
      const statusText = () => probe.locator('[role="status"]').first().innerText();
      const before = await statusText();
      await probe.locator('button').first().click();
      await page.waitForFunction(() => document.querySelector('[data-probe="http:fetch"] [role="status"]')?.textContent?.includes('204'));
      const successText = await statusText();
      const successError = await probe.locator('.dshws-action-error, [data-state="error"]').count();
      status = 429;
      await probe.locator('button').first().click();
      await page.waitForFunction(() =>
        document.querySelector('[data-probe="http:fetch"] [role="status"]')?.textContent?.includes('HTTP 429'),
      );
      const failureText = await statusText();
      const failureError = await probe.locator('.dshws-action-error, [data-state="error"]').count();
      const passed =
        before !== successText && successText.includes('204') && successError === 0 && failureText.includes('429') && failureError === 1;
      console.log(evidence('丁 验证状态变化', successError, failureError, passed ? 0 : 1, `${before} → ${successText} → ${failureText}`));
      return passed;
    } finally {
      await page.unroute('**/dsh-reach/health').catch(() => undefined);
    }
  };
  await runSmokeGroup(page, '丁 验证状态变化', 'ui-smoke-fail-d.png', smokeD);

  const smokeE = async () => {
    await toggleService(page, 'anysearch');
    const serviceSwitch = page.locator('[data-service-row="anysearch"] [role="switch"]').first();
    const switchBefore = await serviceSwitch.getAttribute('aria-checked');
    await serviceSwitch.click();
    await page.waitForFunction(
      ([before]) => document.querySelector('[data-service-row="anysearch"] [role="switch"]')?.getAttribute('aria-checked') !== before,
      [switchBefore],
    );
    const switchChanged = (await serviceSwitch.getAttribute('aria-checked')) !== switchBefore;
    const anysearchStayedOpen =
      (await page.locator('[data-service-detail="anysearch"]').first().isVisible()) &&
      (await page.locator('[data-service-choice="anysearch"]').getAttribute('aria-pressed')) === 'true';
    const anysearchAdvanced = page.locator('[data-service-advanced-toggle="anysearch"]').first();
    if ((await anysearchAdvanced.getAttribute('aria-expanded').catch(() => '')) === 'true') await anysearchAdvanced.click();

    await toggleService(page, 'keenable');
    await page.waitForTimeout(300);
    await page.waitForFunction(
      () =>
        document.querySelector('[data-service-choice="keenable"]')?.getAttribute('aria-pressed') === 'true' &&
        document.querySelector('[data-service-choice="anysearch"]')?.getAttribute('aria-pressed') === 'false',
    );
    const anyState = await page.evaluate(() => {
      const detail = document.querySelector('[data-service-detail="anysearch"]');
      const rect = detail?.getBoundingClientRect();
      return { present: detail !== null, height: rect ? rect.height : 0, hidden: detail?.hasAttribute('hidden') ?? false };
    });
    const anysearchClosed = !anyState.present || anyState.hidden || anyState.height <= 16;
    const advanced = page.locator('[data-service-advanced-toggle="keenable"]').first();
    await advanced.scrollIntoViewIfNeeded().catch(() => undefined);
    await advanced.click();
    await page.waitForFunction(
      () => document.querySelector('[data-service-advanced-toggle="keenable"]')?.getAttribute('aria-expanded') === 'true',
    );
    await page.waitForTimeout(300);
    await page.waitForFunction(
      () => (document.querySelector('[data-service-advanced-panel="keenable"]')?.getBoundingClientRect().height ?? 0) > 1,
    );
    const advancedFields = await page
      .locator('[data-service-detail="keenable"] [data-service-advanced-panel="keenable"] input:visible')
      .count();
    const passed = switchChanged && anysearchStayedOpen && anysearchClosed && advancedFields > 0;
    console.log(
      evidence(
        '戊 服务展开与独立开关',
        switchChanged ? 1 : 0,
        anysearchClosed ? 1 : 0,
        advancedFields,
        '开关独立生效，切换选择不改开关，详情互斥，高级设置可展开',
      ),
    );
    return passed;
  };
  await runSmokeGroup(page, '戊 服务展开与独立开关', 'ui-smoke-fail-e.png', smokeE);
  await reenter(page);

  const smokeF = async () => {
    const serviceSwitch = page.locator(ANYSEARCH_SWITCH).first();
    const original = await serviceSwitch.getAttribute('aria-checked');
    if (original !== 'true' && original !== 'false') {
      throw new Error(`AnySearch 服务开关初始状态无效：${JSON.stringify(original)}`);
    }
    const expected = original === 'true' ? 'false' : 'true';
    const waitService = (want: string) =>
      page
        .waitForFunction(
          ({ selector, expectedState }) => document.querySelector(selector)?.getAttribute('aria-checked') === expectedState,
          { selector: ANYSEARCH_SWITCH, expectedState: want },
          { timeout: 5000 },
        )
        .then(() => true)
        .catch(() => false);
    await serviceSwitch.click();
    const changedOk = await waitService(expected);
    const changed = await serviceSwitch.getAttribute('aria-checked');
    await clickSave(page);
    await reenter(page);
    const persisted = await serviceSwitch.getAttribute('aria-checked');
    await serviceSwitch.click();
    const restoredOk = await waitService(original);
    await clickSave(page);
    const restored = await serviceSwitch.getAttribute('aria-checked');
    const passed = changedOk && restoredOk && persisted === changed && persisted !== original && restored === original;
    console.log(
      evidence(
        '己 保存后重载',
        persisted === changed ? 1 : 0,
        restored === original ? 1 : 0,
        passed ? 0 : 1,
        'AnySearch 服务开关保存读回一致，重载后保持，再恢复原值',
      ),
    );
    return passed;
  };
  await runSmokeGroup(page, '己 保存后重载', 'ui-smoke-fail-f.png', smokeF);

  const smokeG = async () => {
    const fieldValue = async () => {
      await expandField(page, 'fastMaxFallbacks');
      return page.locator('[data-field="fastMaxFallbacks"] input').inputValue();
    };
    const original = await fieldValue();
    const validDraft = original === '5' ? '4' : '5';
    await fillField(page, 'fastMaxFallbacks', validDraft);
    await waitSaveEnabled(page);
    const draftReachedSave = (await page.locator('[data-field="fastMaxFallbacks"] input').inputValue()) === validDraft;
    await reenter(page);
    const discarded = (await fieldValue()) === original;
    await fillField(page, 'fastMaxFallbacks', '0');
    await waitSaveEnabled(page);
    const zeroAccepted = (await page.locator('[data-field="fastMaxFallbacks"] input[aria-invalid="true"]').count()) === 0;
    await fillField(page, 'fastMaxFallbacks', '5');
    await waitSaveEnabled(page);
    const fiveAccepted = (await page.locator('[data-field="fastMaxFallbacks"] input[aria-invalid="true"]').count()) === 0;
    await fillField(page, 'fastMaxFallbacks', '6');
    await waitSaveDisabled(page);
    const invalidMarked = (await page.locator('[data-field="fastMaxFallbacks"] input[aria-invalid="true"]').count()) === 1;
    const numericHelp = await checkNumericFieldHelp(page);
    await reenter(page);
    const invalidDiscarded = (await fieldValue()) === original;
    const passed = draftReachedSave && discarded && zeroAccepted && fiveAccepted && invalidMarked && invalidDiscarded && numericHelp.passed;
    console.log(
      evidence(
        '庚 草稿与无效值',
        zeroAccepted && fiveAccepted ? 1 : 0,
        invalidMarked ? 1 : 0,
        invalidDiscarded ? 0 : 1,
        '0 与 5 可编辑，未保存草稿重载后消失，6 阻止保存且不落盘',
      ),
    );
    return passed;
  };
  await runSmokeGroup(page, '庚 草稿与无效值', 'ui-smoke-fail-g.png', smokeG);

  const smokeH = async () => {
    const countOf = (value: string) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean).length;
    const orderValue = async (field: string) => {
      const input = page.locator(`[data-field="${field}"] input`).first();
      await input.waitFor({ state: 'visible' });
      return input.inputValue();
    };
    await openGlobalAdvanced(page);
    await openCard(page, 'fetch');
    await setFetchMode(page, '快速');
    await openGlobalAdvanced(page);
    await openCard(page, 'routing');
    await openGroup(page, 'routing');
    const longError = await checkLongErrorContainment(page);
    await fillField(page, 'fetchOrder', 'http');
    const fast = await orderValue('fetchOrder');
    await openCard(page, 'fetch');
    await setFetchMode(page, '干净');
    await openCard(page, 'routing');
    await fillField(page, 'cleanFetchOrder', 'keenable,http');
    const clean = await orderValue('cleanFetchOrder');
    await openCard(page, 'fetch');
    await setFetchMode(page, '快速');
    await openCard(page, 'routing');
    const restored = await orderValue('fetchOrder');
    const passed = longError.passed && countOf(fast) === 1 && countOf(clean) === 2 && restored === fast;
    console.log('抓取顺序摘要', fast, '→', clean, '→', restored, '长错误几何=', longError.passed);
    return passed;
  };
  await runSmokeGroup(page, '辛 抓取顺序', 'ui-smoke-fail-h.png', smokeH);

  const smokeI = async () => {
    await reenter(page);
    const disclosureOf = (id: string) => page.locator(`[data-service-choice="${id}"]`).first();
    const switchOf = (id: string) => page.locator(`[data-service-row="${id}"] [role="switch"]`).first();
    const describedStatusOf = async (id: string) => {
      const serviceSwitch = switchOf(id);
      await serviceSwitch.focus();
      return serviceSwitch.evaluate((root: BrowserElement) => {
        const ids = (root.getAttribute('aria-describedby') ?? '').split(/\s+/u).filter(Boolean);
        const targets = ids.map((targetId) => document.getElementById(targetId));
        const row = root.closest('[data-service-row]');
        return {
          focused: document.activeElement === root,
          targetsExist: ids.length > 0 && targets.every((target) => target !== null),
          text: targets
            .map((target) => target?.textContent?.trim() ?? '')
            .join(' ')
            .trim(),
          inRow: targets.every((target) => target !== null && row !== null && row.contains(target)),
        };
      });
    };
    const anysearchDisclosure = disclosureOf('anysearch');
    const anysearchSwitch = switchOf('anysearch');
    const switchAtStart = await anysearchSwitch.getAttribute('aria-checked');
    await anysearchDisclosure.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-service-choice="anysearch"]')?.getAttribute('aria-pressed') === 'true');
    await page.locator('[data-service-detail="anysearch"]').first().waitFor({ state: 'visible' });
    const keyboardOpenedAlone = (await anysearchSwitch.getAttribute('aria-checked')) === switchAtStart;
    await anysearchSwitch.focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(
      ([before]) => document.querySelector('[data-service-row="anysearch"] [role="switch"]')?.getAttribute('aria-checked') !== before,
      [switchAtStart],
    );
    const switchDraft = await anysearchSwitch.getAttribute('aria-checked');
    const switchKeptFoldOpen =
      (await anysearchDisclosure.getAttribute('aria-pressed')) === 'true' &&
      (await page.locator('[data-service-detail="anysearch"]').first().isVisible());
    const anysearchDescription = await describedStatusOf('anysearch');
    const zhihuDescription = await describedStatusOf('zhihu');
    const descriptionsLinked =
      anysearchDescription.focused &&
      anysearchDescription.targetsExist &&
      anysearchDescription.text !== '' &&
      anysearchDescription.inRow &&
      zhihuDescription.focused &&
      zhihuDescription.targetsExist &&
      zhihuDescription.text !== '' &&
      zhihuDescription.inRow;
    const advancedToggle = page.locator('[data-service-advanced-toggle="anysearch"]').first();
    const advancedExpanded = () =>
      page.evaluate(() => document.querySelector('[data-service-advanced-toggle="anysearch"]')?.getAttribute('aria-expanded') === 'true');
    const openAdvancedByKeyboard = async () => {
      if (await advancedExpanded()) return;
      await advancedToggle.scrollIntoViewIfNeeded().catch(() => undefined);
      await advancedToggle.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(
        () => document.querySelector('[data-service-advanced-toggle="anysearch"]')?.getAttribute('aria-expanded') === 'true',
      );
    };
    await openAdvancedByKeyboard();
    const tagInput = page.locator('[data-field="anysearchTag"] input').first();
    await tagInput.fill('draftprobe');
    await page.waitForFunction(() => document.querySelector('[data-field="anysearchTag"] input')?.value === 'draftprobe');
    await disclosureOf('keenable').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () =>
        document.querySelector('[data-service-choice="keenable"]')?.getAttribute('aria-pressed') === 'true' &&
        document.querySelector('[data-service-choice="anysearch"]')?.getAttribute('aria-pressed') === 'false',
    );
    await disclosureOf('anysearch').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-service-choice="anysearch"]')?.getAttribute('aria-pressed') === 'true');
    await page.locator('[data-service-detail="anysearch"]').first().waitFor({ state: 'visible' });
    await openAdvancedByKeyboard();
    await page.waitForFunction(() => document.querySelector('[data-field="anysearchTag"] input')?.value === 'draftprobe');
    const draftAfterSwitch =
      (await tagInput.inputValue()) === 'draftprobe' && (await anysearchSwitch.getAttribute('aria-checked')) === switchDraft;
    await disclosureOf('keenable').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-service-choice="keenable"]')?.getAttribute('aria-pressed') === 'true');
    await disclosureOf('anysearch').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-service-choice="anysearch"]')?.getAttribute('aria-pressed') === 'true');
    await openAdvancedByKeyboard();
    const draftAfterRapidReopen =
      (await tagInput.inputValue()) === 'draftprobe' && (await anysearchSwitch.getAttribute('aria-checked')) === switchDraft;
    const passed = keyboardOpenedAlone && switchKeptFoldOpen && descriptionsLinked && draftAfterSwitch && draftAfterRapidReopen;
    console.log(
      evidence(
        '壬 键盘折叠与草稿',
        keyboardOpenedAlone && switchKeptFoldOpen && descriptionsLinked ? 1 : 0,
        draftAfterSwitch ? 1 : 0,
        draftAfterRapidReopen ? 0 : 1,
        '键盘选择不改变开关，切换服务后未保存草稿仍在，开关描述指向本行状态',
      ),
    );
    await reenter(page);
    return passed;
  };
  await runSmokeGroup(page, '壬 键盘折叠与草稿', 'ui-smoke-fail-i.png', smokeI);

  const mobileContext = await createSettingsContext(browser, { locale: 'zh-CN' });
  let mobilePage: Page | undefined;
  const smokeJ = async () => {
    try {
      mobilePage = await mobileContext.newPage();
      await gotoLogin(mobilePage);
      await enterSettings(mobilePage);
      await mobilePage.setViewportSize({ width: 390, height: 844 });
      await mobilePage.waitForTimeout(600);
      const listInitiallyVisible = await mobilePage
        .locator('[data-service-list]')
        .first()
        .isVisible()
        .catch(() => false);
      const backInitiallyVisible = await mobilePage
        .locator('[data-service-back]')
        .first()
        .isVisible()
        .catch(() => false);
      await mobilePage.locator('[data-service-choice="keenable"]').first().click();
      await mobilePage.locator('[data-service-detail="keenable"]').first().waitFor({ state: 'visible' });
      const detailVisible = await mobilePage.locator('[data-service-detail="keenable"]').first().isVisible();
      const listReplaced = !(await mobilePage
        .locator('[data-service-list]')
        .first()
        .isVisible()
        .catch(() => false));
      const backVisible = await mobilePage
        .locator('[data-service-back]')
        .first()
        .isVisible()
        .catch(() => false);
      const focusOnBack = await mobilePage
        .waitForFunction(() => document.activeElement?.hasAttribute('data-service-back'), null, { timeout: 5000 })
        .then(() => true)
        .catch(() => false);
      const detailSwitch = mobilePage
        .locator('[data-service-detail="keenable"] [data-field="keenableSearchEnabled"] [role="switch"]')
        .first();
      const switchBefore = await detailSwitch.getAttribute('aria-checked');
      await detailSwitch.click();
      await mobilePage.waitForFunction(
        ([before]) =>
          document
            .querySelector('[data-service-detail="keenable"] [data-field="keenableSearchEnabled"] [role="switch"]')
            ?.getAttribute('aria-checked') !== before,
        [switchBefore],
      );
      await mobilePage.locator('[data-service-back]').first().click();
      await mobilePage.waitForFunction(() => {
        const list = document.querySelector('[data-service-list]');
        return list !== null && list.getBoundingClientRect().height > 0;
      });
      const focusRestored = await mobilePage
        .waitForFunction(() => document.activeElement?.getAttribute('data-service-choice') === 'keenable', null, { timeout: 5000 })
        .then(() => true)
        .catch(() => false);
      await mobilePage.locator('[data-service-choice="keenable"]').first().click();
      await mobilePage.locator('[data-service-detail="keenable"]').first().waitFor({ state: 'visible' });
      const draftKept =
        (await mobilePage
          .locator('[data-service-detail="keenable"] [data-field="keenableSearchEnabled"] [role="switch"]')
          .first()
          .getAttribute('aria-checked')) !== switchBefore;
      await mobilePage.locator('[data-service-detail="keenable"] [data-field="keenableSearchEnabled"] [role="switch"]').first().click();
      const passed =
        listInitiallyVisible &&
        !backInitiallyVisible &&
        detailVisible &&
        listReplaced &&
        backVisible &&
        focusOnBack &&
        focusRestored &&
        draftKept;
      console.log(
        evidence(
          '癸 窄屏钻入与返回',
          detailVisible && listReplaced ? 1 : 0,
          focusOnBack && focusRestored ? 1 : 0,
          draftKept ? 0 : 1,
          '窄屏默认列表，选中后原位换详情，返回焦点还原且草稿保留',
        ),
      );
      return passed;
    } finally {
      await mobileContext.close().catch(() => undefined);
    }
  };
  await runSmokeGroup(() => mobilePage ?? page, '癸 窄屏钻入与返回', 'ui-smoke-fail-j.png', smokeJ);

  const smokeK = async () => {
    try {
      await reenter(page);
      const slotPayload: { current: unknown } = { current: undefined };
      const slotOne: { current: unknown } = { current: undefined };
      const sentSlots: number[] = [];
      let slotCalls = 0;
      await page.route('**/dsh-reach/quotas', async (route) => {
        const payload: unknown = JSON.parse(route.request().postData() ?? '{}');
        slotPayload.current = payload;
        const slotField = payload !== null && typeof payload === 'object' && 'slot' in payload ? payload.slot : undefined;
        const slot = Number(slotField ?? 1);
        sentSlots.push(slot);
        slotCalls += 1;
        if (slot === 2) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              providers: { keenable: { ok: true, slot: 2, status: 'connected', scope: 'planet', remaining: 99, currency: 'USD' } },
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            providers: { keenable: { ok: true, slot, status: 'connected', scope: 'organization', remaining: 40 + slot, currency: 'USD' } },
          }),
        });
      });
      let tempRef = `DSH_REACH_UI_TEST_KEENABLE_${process.pid}_${Date.now()}`;
      if (tempRef === originalSettings.keenableApiKeyEnv) tempRef = `${tempRef}_X`;
      tempCredentialRef = tempRef;
      await ensureServiceAdvancedPanel(page, 'keenable');
      await page.locator('[data-field="keenableApiKeyEnv"] input').first().fill(tempRef);
      await page.waitForFunction((value) => document.querySelector('[data-field="keenableApiKeyEnv"] input')?.value === value, tempRef);
      await clickSave(page);
      await ensureServiceAdvancedPanel(page, 'keenable');
      if ((await fieldValue(page, 'keenableApiKeyEnv')) !== tempRef) throw new Error('临时 credential-ref 未生效');
      await page.waitForFunction(
        () => {
          const block = document.querySelector('[data-key-block="keenable"]');
          return block !== null && block.querySelectorAll('.dshws-key-saved').length === 0;
        },
        undefined,
        { timeout: 5000 },
      );
      await page.locator('[data-secret="keenable:1"] input').first().fill('fake-slot-one');
      const disabledBeforeSave = await page.locator('[data-quota-slot="keenable:0"] button').isDisabled();
      await clickSave(page);
      await page.waitForFunction(() => document.querySelector('[data-secret="keenable:1"] .dshws-key-saved') !== null);
      await page.locator('[data-quota-slot="keenable:0"] button').click();
      await page.waitForFunction(() =>
        document.querySelector('[data-quota-slot="keenable:0"] [role="status"]')?.textContent?.includes('41'),
      );
      slotOne.current = slotPayload.current;
      const slotOneText = await page.locator('[data-quota-slot="keenable:0"] [role="status"]').innerText();
      await screenshot(page, 'slot-ui-slot1.png');
      await page.locator('[data-key-block="keenable"]').getByRole('button', { name: '添加 Key', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-quota-slot="keenable:1"] button') !== null);
      const slotTwoDisabled = await page.locator('[data-quota-slot="keenable:1"] button').isDisabled();
      await page.locator('[data-secret="keenable:2"] input').first().fill('fake-slot-two');
      await clickSave(page);
      await page.waitForFunction(() => document.querySelector('[data-secret="keenable:2"] .dshws-key-saved') !== null);
      const slotOneInvalidated = await page.locator('[data-quota-slot="keenable:0"] [role="status"]').innerText();
      await page.locator('[data-quota-slot="keenable:1"] button').click();
      await page.waitForFunction(() =>
        document.querySelector('[data-quota-slot="keenable:1"] [role="status"]')?.textContent?.includes('额度范围不受支持'),
      );
      const slotTwoPayload = slotPayload.current;
      const slotTwoText = await page.locator('[data-quota-slot="keenable:1"] [role="status"]').innerText();
      await page.locator('[data-quota-slot="keenable:0"] button').click();
      await page.waitForFunction(() =>
        document.querySelector('[data-quota-slot="keenable:0"] [role="status"]')?.textContent?.includes('41USD'),
      );
      const slotOneAfter = await page.locator('[data-quota-slot="keenable:0"] [role="status"]').innerText();
      await screenshot(page, 'slot-ui-slot2.png');
      await page.locator('[data-secret="keenable:1"] .dshws-key-actions button').first().click();
      const slotOneReset = await page.locator('[data-quota-slot="keenable:0"] [role="status"]').innerText();
      const sharedNote = await page.locator('[data-key-block="keenable"] [data-slot-quota-note]').count();
      await ensureServiceAdvancedPanel(page, 'exa');
      const exaBlock = page.locator('[data-key-block="exa"]');
      const noExaQuotaNote =
        (await exaBlock.count()) === 1 &&
        (await exaBlock.locator('[data-secret]').count()) >= 1 &&
        (await exaBlock.locator('[data-slot-quota-note]').count()) === 0;
      await toggleService(page, 'zhihu');
      const zhihuAdd = page.locator('[data-key-block="zhihu"]').getByRole('button', { name: '添加 Key', exact: true });
      await zhihuAdd.click();
      await zhihuAdd.click();
      await page.waitForTimeout(400);
      const zhihuSlots = await page.locator('[data-key-block="zhihu"] [data-secret]').count();
      const slotOneField =
        slotOne.current !== null && typeof slotOne.current === 'object' && 'slot' in slotOne.current ? slotOne.current.slot : undefined;
      const slotTwoField =
        slotTwoPayload !== null && typeof slotTwoPayload === 'object' && 'slot' in slotTwoPayload ? slotTwoPayload.slot : undefined;
      const passed =
        disabledBeforeSave &&
        slotOneField === 1 &&
        sentSlots[0] === 1 &&
        slotOneText.includes('组织范围') &&
        slotOneText.includes('41USD') &&
        slotTwoDisabled &&
        slotOneInvalidated === '未查询' &&
        slotTwoText.includes('额度范围不受支持') &&
        slotTwoField === 2 &&
        sentSlots[1] === 2 &&
        slotOneAfter.includes('41USD') &&
        slotOneReset === '未查询' &&
        slotCalls === 3 &&
        sharedNote >= 1 &&
        noExaQuotaNote &&
        zhihuSlots >= 3;
      console.log(
        evidence(
          '子 逐槽额度',
          disabledBeforeSave ? 1 : 0,
          slotOneField === 1 && sentSlots[0] === 1 ? 1 : 0,
          zhihuSlots,
          '未保存禁查、仅查本槽、未配槽禁用、仅支持额度查询的服务显示共享说明、知乎多槽展开',
        ),
      );
      return passed;
    } finally {
      await page.unroute('**/dsh-reach/quotas').catch(() => undefined);
    }
  };
  await runSmokeGroup(page, '子 逐槽额度', 'ui-smoke-fail-k.png', smokeK);
} finally {
  try {
    if (settingsSnapshot !== undefined) {
      await cleanupUiRun(browser, settingsSnapshot, tempCredentialRef);
    }
  } catch (error) {
    cleanupPassed = false;
    console.log(`清理恢复失败：${safeMessage(error)}`);
  } finally {
    await browser.close();
  }
}

process.exitCode = results.every(Boolean) && results.length === 14 && cleanupPassed ? 0 : 1;
