#!/usr/bin/env node
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { evidenceLine } from '../scripts/verify-live/shared.mjs';

const sessionPath = process.argv[2];
if (sessionPath === undefined || sessionPath === '') {
  console.log('用法：node e2e/ui-settings.mjs <会话文件路径>');
  process.exit(1);
}

const session = JSON.parse(await readFile(sessionPath, 'utf8'));
const artifactDir = session.artifactDir;
await mkdir(artifactDir, { recursive: true });

function safeMessage(error) {
  const raw = String(error?.message ?? error);
  return raw
    .split(session.loginUrl)
    .join('[登录链接]')
    .replace(/([?&](?:token|key|api_key|apikey|access_token)=)[^&\s"']+/giu, '$1[redacted]');
}

async function gotoLogin(page) {
  try {
    await page.goto(session.loginUrl, { waitUntil: 'domcontentloaded' });
  } catch (error) {
    throw new Error(`打开登录链接失败（${error?.name ?? 'Error'}）`);
  }
}

async function dismissGuide(page, expectGuide) {
  if (expectGuide) {
    await page
      .waitForFunction(
        () =>
          [...document.querySelectorAll('button')].some(
            (button) => button.getAttribute('aria-label') === '关闭' || button.textContent.trim() === '继续',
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
          button.getAttribute('aria-label') === '关闭' || button.textContent.trim() === '继续' || button.textContent.trim() === '关闭',
      );
      if (target !== undefined) {
        target.click();
        return 'clicked';
      }
      const sidebar = document.querySelector('button[aria-label="插件"]');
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

async function scrollPluginList(page) {
  await page.evaluate(() => {
    const containers = [...document.querySelectorAll('*')].filter((element) => String(element.className).includes('pageBody'));
    for (const container of containers) container.scrollTop = container.scrollHeight;
    window.scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForTimeout(500);
}

async function closeOnboardingDialogs(page) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const acted = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (dialog === null) return false;
      const cont = [...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === '继续');
      if (cont !== undefined) {
        cont.click();
        return true;
      }
      const close = dialog.querySelector("button[aria-label='关闭']");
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

async function enterSettings(page) {
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="插件"]') !== null ||
      [...document.querySelectorAll('button')].some(
        (button) => button.getAttribute('aria-label') === '关闭' || button.textContent.trim() === '继续',
      ),
  );
  await closeOnboardingDialogs(page);
  await dismissGuide(page, true);
  await page.locator('button[aria-label="插件"]').click();
  await page.waitForTimeout(800);
  await dismissGuide(page, false);
  await scrollPluginList(page);
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="查看 DSH-Reach"]') !== null ||
      [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'DSH-Reach'),
  );
  await closeOnboardingDialogs(page);
  try {
    await page.locator('button[aria-label="查看 DSH-Reach"]').click();
  } catch {
    await page.evaluate(() => {
      const target =
        document.querySelector('button[aria-label="查看 DSH-Reach"]') ??
        [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'DSH-Reach');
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

async function waitSaveEnabled(page) {
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === '保存');
    return button !== undefined && !button.disabled;
  });
}

async function waitSaveDisabled(page) {
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === '保存');
    return button !== undefined && button.disabled;
  });
}

async function clickSave(page) {
  await waitSaveEnabled(page);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await waitSaveDisabled(page);
}

async function reenter(page) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await enterSettings(page);
}

async function reportVerdict(page, label, passed, file) {
  console.log(`${label}：${passed ? '通过' : '失败'}`);
  if (!passed) await screenshot(page, file);
}

async function reportFailure(page, label, file, error) {
  console.log(`${label}：失败（${safeMessage(error)}）`);
  await screenshot(page, file);
}

async function closeQuietly(page) {
  if (page !== undefined) await page.close().catch(() => undefined);
}

async function ensureVisible(page, selector) {
  const target = page.locator(selector).first();
  if (await target.isVisible().catch(() => false)) return;
  await target.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(500);
}

async function openGlobalAdvanced(page) {
  const toggle = page.locator('.dshws-global-advanced-toggle');
  if ((await toggle.getAttribute('aria-expanded').catch(() => '')) !== 'true') {
    await toggle.scrollIntoViewIfNeeded().catch(() => undefined);
    await toggle.click();
    await page.waitForFunction(() => document.querySelector('.dshws-global-advanced-toggle')?.getAttribute('aria-expanded') === 'true');
  }
  await ensureVisible(page, '.dshws-global-advanced-body');
}

async function openCard(page, card) {
  const body = page.locator(`[data-card="${card}"] .dshws-advanced-card-body`);
  const toggle = page.locator(`[data-card="${card}"] .dshws-fold-toggle`);
  if ((await body.getAttribute('data-open').catch(() => '')) !== 'true') {
    await toggle.scrollIntoViewIfNeeded().catch(() => undefined);
    await toggle.click();
    await page.waitForFunction(
      (id) => document.querySelector(`[data-card="${id}"] .dshws-advanced-card-body`)?.getAttribute('data-open') === 'true',
      card,
    );
  }
  await ensureVisible(page, `[data-card="${card}"] .dshws-advanced-card-body`);
}

async function openGroup(page, card, group) {
  const body = page.locator(`[data-card="${card}"] [data-group="${group}"] .dshws-nested-body`);
  const toggle = page.locator(`[data-card="${card}"] [data-group="${group}"] .dshws-nested-toggle`);
  if ((await body.count()) === 0) return;
  if ((await body.getAttribute('data-open').catch(() => '')) !== 'true') {
    await toggle.scrollIntoViewIfNeeded().catch(() => undefined);
    await toggle.click();
    await page.waitForFunction(
      ([cardId, groupId]) =>
        document.querySelector(`[data-card="${cardId}"] [data-group="${groupId}"] .dshws-nested-body`)?.getAttribute('data-open') ===
        'true',
      [card, group],
    );
  }
  await ensureVisible(page, `[data-card="${card}"] [data-group="${group}"] .dshws-nested-body`);
}

async function setSearchMode(page, modeId, label) {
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

async function setFetchMode(page, label) {
  const field = page.locator('[data-field="fetchMode"]');
  const current = async () => field.evaluate((root) => root.querySelector('.dshws-field-control button')?.textContent?.trim() ?? '');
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
    (want) => document.querySelector('[data-field="fetchMode"] .dshws-field-control button')?.textContent?.trim() === want,
    label,
  );
}

async function expandField(page, field) {
  const input = page.locator(`[data-field="${field}"] input`).first();
  if (await input.isVisible().catch(() => false)) return;
  if (field === 'fastMaxFallbacks') {
    await setSearchMode(page, 'fast', '快速');
    await openGlobalAdvanced(page);
    await openCard(page, 'search');
    await openGroup(page, 'search', 'quality');
    await page.waitForFunction(() => {
      const input = document.querySelector('[data-field="fastMaxFallbacks"] input');
      const card = document.querySelector('[data-card="search"] .dshws-advanced-card-body');
      const group = document.querySelector('[data-card="search"] [data-group="quality"] .dshws-nested-body');
      return (
        input !== null &&
        !input.closest('[inert]') &&
        card?.getAttribute('data-open') === 'true' &&
        group?.getAttribute('data-open') === 'true' &&
        input.getBoundingClientRect().height > 0
      );
    });
  }
  await input.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(300);
}

async function fillField(page, field, value) {
  await expandField(page, field);
  let input = page.locator(`[data-field="${field}"] input`).first();
  if (field === 'requestTimeoutMs') {
    await openGlobalAdvanced(page);
    await openCard(page, 'routing');
    await openGroup(page, 'routing', 'limits');
    await expandField(page, field);
    input = page.locator(`[data-field="${field}"] input`).first();
  }
  await input.waitFor({ state: 'visible' });
  await input.fill(value);
}

async function selectedTabIndex(page, field) {
  return page.evaluate((name) => {
    const tabs = [...document.querySelectorAll(`[data-field="${name}"] [role="tab"]`)];
    return tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
  }, field);
}

async function toggleService(page, id) {
  await page.locator(`[data-backend="${id}"] .dshws-backend-disclosure`).first().click();
}

async function screenshot(page, name) {
  try {
    await page.screenshot({ path: join(artifactDir, name), fullPage: true });
  } catch {
    return;
  }
}

const results = [];
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
  const context = await browser.newContext({ locale: 'zh-CN' });
  context.setDefaultTimeout(30_000);
  const page = await context.newPage();
  await gotoLogin(page);
  await enterSettings(page);

  let smokeA = false;
  try {
    const surface = await page.evaluate(() => ({
      settings: document.querySelectorAll('[data-page="settings"]').length,
      busy: document.querySelector('[data-page="settings"]')?.getAttribute('aria-busy'),
      backends: [...document.querySelectorAll('[data-backend]')].map((element) => element.getAttribute('data-backend')),
      modeTabs: [...document.querySelectorAll('[data-field="searchMode"] [role="tab"]')].map((element) =>
        (element.getAttribute('aria-controls') ?? '')
          .replace(/-panel$/u, '')
          .split('-')
          .at(-1),
      ),
      selectedModes: document.querySelectorAll('[data-field="searchMode"] [role="tab"][aria-selected="true"]').length,
      cloud: document.querySelectorAll('[data-field="cloudFetchEnabled"]').length,
      cloudSwitches: document.querySelectorAll('[data-field="cloudFetchEnabled"] [role="switch"]').length,
      pageColor: getComputedStyle(document.querySelector('.dshws-page')).color,
    }));
    const required = ['zhihu', 'anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'crawl4ai', 'http'];
    const retired = ['aihot', 'bing', 'github', 'bilibili', 'siliconflow'];
    const missing = required.filter((id) => !surface.backends.includes(id));
    const stale = retired.filter((id) => surface.backends.includes(id));
    const hostProbe = await context.newPage();
    let hostUnpolluted = false;
    let themeAdapted = false;
    let reducedMotionOk = false;
    let hoverChanges = false;
    let focusRingVisible = false;
    try {
      await gotoLogin(hostProbe);
      await dismissGuide(hostProbe, false);
      const hostStyleOf = () =>
        hostProbe.evaluate(() => {
          const host = document.querySelector('button[aria-label="插件"]');
          if (host === null) return null;
          const style = getComputedStyle(host);
          return [style.backgroundColor, style.color, style.fontWeight, style.boxSizing].join('|');
        });
      const hostBefore = await hostStyleOf();
      await enterSettings(hostProbe);
      hostUnpolluted = hostBefore !== null && hostBefore === (await hostStyleOf());
      const darkContext = await browser.newContext({ locale: 'zh-CN', colorScheme: 'dark', reducedMotion: 'reduce' });
      try {
        const darkPage = await darkContext.newPage();
        await gotoLogin(darkPage);
        await enterSettings(darkPage);
        themeAdapted = await darkPage.evaluate(
          (lightColor) => getComputedStyle(document.querySelector('.dshws-page')).color !== lightColor,
          surface.pageColor,
        );
        reducedMotionOk = await darkPage.evaluate(
          () => getComputedStyle(document.querySelector('.dshws-chevron')).transitionDuration === '0s',
        );
      } finally {
        await darkContext.close();
      }
      const disclosure = page.locator('.dshws-disclosure-button').first();
      await disclosure.waitFor({ state: 'visible' });
      const restingBackground = await disclosure.evaluate((element) => getComputedStyle(element).backgroundColor);
      await disclosure.hover();
      hoverChanges = restingBackground !== (await disclosure.evaluate((element) => getComputedStyle(element).backgroundColor));
      await disclosure.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      focusRingVisible = await disclosure.evaluate(
        (element) => document.activeElement === element && getComputedStyle(element).outlineStyle === 'solid',
      );
    } finally {
      await closeQuietly(hostProbe);
    }
    console.log(
      evidenceLine(
        '甲 样式与主题',
        hostUnpolluted ? 1 : 0,
        themeAdapted ? 1 : 0,
        reducedMotionOk ? 1 : 0,
        `悬停背景变化=${hoverChanges}，键盘焦点环=${focusRingVisible}，均为真才通过`,
      ),
    );
    smokeA =
      surface.settings === 1 &&
      surface.busy !== 'true' &&
      missing.length === 0 &&
      stale.length === 0 &&
      surface.modeTabs.slice().sort().join() === 'auto,fast,quality' &&
      surface.selectedModes === 1 &&
      surface.cloud === 1 &&
      surface.cloudSwitches === 1 &&
      hostUnpolluted &&
      themeAdapted &&
      reducedMotionOk &&
      hoverChanges &&
      focusRingVisible;
    console.log(
      evidenceLine(
        '甲 设置页契约',
        surface.settings,
        missing.length,
        stale.length,
        '设置区=1，所需服务齐全，退役服务=0，三段模式与独立云开关存在',
      ),
    );
    await reportVerdict(page, '甲 设置页挂载', smokeA, 'ui-smoke-fail-a.png');
  } catch (error) {
    await reportFailure(page, '甲 设置页挂载', 'ui-smoke-fail-a.png', error);
  }
  results.push(smokeA);

  let smokeB = false;
  try {
    const cloudChecked = () =>
      page.evaluate(() => document.querySelector('[data-field="cloudFetchEnabled"] [role="switch"]')?.getAttribute('aria-checked') ?? '');
    const tabs = page.locator('[data-field="searchMode"] [role="tab"]');
    const tabCount = await tabs.count();
    const originalMode = await selectedTabIndex(page, 'searchMode');
    const nextMode = (originalMode + 1) % tabCount;
    const originalCloud = await cloudChecked();
    await tabs.nth(nextMode).click();
    const modeChanged = (await selectedTabIndex(page, 'searchMode')) === nextMode;
    await page.locator('[data-field="cloudFetchEnabled"] [role="switch"]').click();
    const cloudChanged = (await cloudChecked()) !== originalCloud;
    await tabs.nth(originalMode).click();
    await page.locator('[data-field="cloudFetchEnabled"] [role="switch"]').click();
    const restored = (await selectedTabIndex(page, 'searchMode')) === originalMode && (await cloudChecked()) === originalCloud;
    smokeB = modeChanged && cloudChanged && restored;
    console.log(
      evidenceLine(
        '乙 模式与云授权状态',
        modeChanged ? 1 : 0,
        cloudChanged ? 1 : 0,
        restored ? 0 : 1,
        '模式与云授权均发生可观察变化并恢复',
      ),
    );
    await reportVerdict(page, '乙 模式与云授权状态', smokeB, 'ui-smoke-fail-b.png');
  } catch (error) {
    await reportFailure(page, '乙 模式与云授权状态', 'ui-smoke-fail-b.png', error);
  }
  results.push(smokeB);
  await reenter(page);

  let smokeC = false;
  let pageB;
  try {
    await setSearchMode(page, 'fast', '快速');
    await reenter(page);
    await setSearchMode(page, 'fast', '快速');
    await openGlobalAdvanced(page);
    await openCard(page, 'search');
    await openGroup(page, 'search', 'quality');
    await fillField(page, 'fastMaxFallbacks', '2');
    await page.waitForFunction(() => document.querySelector('[data-field="fastMaxFallbacks"] input')?.value === '2');
    pageB = await context.newPage();
    await gotoLogin(pageB);
    await enterSettings(pageB);
    await setSearchMode(pageB, 'fast', '快速');
    await openGlobalAdvanced(pageB);
    await openCard(pageB, 'search');
    await openGroup(pageB, 'search', 'quality');
    await pageB.waitForFunction(() => document.querySelector('[data-field="fastMaxFallbacks"] input')?.value === '5');
    await fillField(pageB, 'requestTimeoutMs', '46000');
    await pageB.waitForFunction(() => document.querySelector('[data-field="requestTimeoutMs"] input')?.value === '46000');
    await openGlobalAdvanced(pageB);
    await openCard(pageB, 'search');
    await openGroup(pageB, 'search', 'quality');
    await pageB.waitForFunction(() => document.querySelector('[data-field="fastMaxFallbacks"] input')?.value === '5');
    await clickSave(pageB);
    const secondFailure = await pageB.locator('[data-save-failure]').count();
    await waitSaveEnabled(page);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-save-failure]').length >= 1);
    const conflictCount = await page.locator('[data-save-failure]').count();
    await fillField(page, 'fastMaxFallbacks', '3');
    await page.waitForFunction(() => document.querySelectorAll('[data-save-failure]').length === 0);
    const clearedCount = await page.locator('[data-save-failure]').count();
    smokeC = secondFailure === 0 && conflictCount === 1 && clearedCount === 0;
    console.log(evidenceLine('丙 双页冲突与清零', conflictCount, clearedCount, secondFailure, '第二页保存无横幅、第一页冲突=1、改后=0'));
    await reportVerdict(page, '丙 双页冲突与清零', smokeC, 'ui-smoke-fail-c.png');
  } catch (error) {
    await reportFailure(page, '丙 双页冲突与清零', 'ui-smoke-fail-c.png', error);
    if (pageB !== undefined) await screenshot(pageB, 'ui-smoke-fail-c-second.png');
  } finally {
    await closeQuietly(pageB);
  }
  results.push(smokeC);
  await reenter(page);

  let smokeD = false;
  try {
    let status = 204;
    await page.route('**/dsh-reach/health', async (route) => {
      const payload = JSON.parse(route.request().postData() ?? '{}');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          status === 204
            ? { ok: true, capability: payload.capability, latencyMs: 12, statusCode: 204, count: 1 }
            : { ok: false, capability: payload.capability, code: 'WEB_RATE_LIMITED', message: 'HTTP 429 request failed' },
        ),
      });
    });
    await toggleService(page, 'http');
    await page.locator('[data-backend-body="http"]').waitFor({ state: 'visible' });
    const probe = page.locator('[data-probe="http:fetch"]');
    await probe.waitFor({ state: 'visible' });
    const statusText = () => probe.locator('[role="status"]').first().innerText();
    const before = await statusText();
    await probe.locator('button').first().click();
    await page.waitForFunction(() => document.querySelector('[data-probe="http:fetch"] [role="status"]')?.textContent.includes('204'));
    const successText = await statusText();
    const successError = await probe.locator('.dshws-action-error').count();
    status = 429;
    await probe.locator('button').first().click();
    await page.waitForFunction(() => document.querySelector('[data-probe="http:fetch"] [role="status"]')?.textContent.includes('HTTP 429'));
    const failureText = await statusText();
    const failureError = await probe.locator('.dshws-action-error').count();
    smokeD =
      before !== successText && successText.includes('204') && successError === 0 && failureText.includes('429') && failureError === 1;
    console.log(evidenceLine('丁 验证状态变化', successError, failureError, smokeD ? 0 : 1, `${before} → ${successText} → ${failureText}`));
    await reportVerdict(page, '丁 验证状态变化', smokeD, 'ui-smoke-fail-d.png');
  } catch (error) {
    await reportFailure(page, '丁 验证状态变化', 'ui-smoke-fail-d.png', error);
  } finally {
    await page.unroute('**/dsh-reach/health').catch(() => undefined);
  }
  results.push(smokeD);

  let serviceStructure = false;
  try {
    await toggleService(page, 'anysearch');
    await page.locator('[data-backend-body="anysearch"]').waitFor({ state: 'visible' });
    const serviceSwitch = page.locator('[data-backend="anysearch"] [role="switch"]').first();
    const switchBefore = await serviceSwitch.getAttribute('aria-checked');
    await serviceSwitch.click();
    await page.waitForFunction(
      ([before]) => document.querySelector('[data-backend="anysearch"] [role="switch"]')?.getAttribute('aria-checked') !== before,
      [switchBefore],
    );
    const switchChanged = (await serviceSwitch.getAttribute('aria-checked')) !== switchBefore;
    const anysearchStayedOpen = await page.locator('[data-backend-body="anysearch"]').isVisible();
    const anysearchAdvanced = page.locator('[data-backend-body="anysearch"] [data-service-advanced="anysearch"] [aria-expanded]');
    if ((await anysearchAdvanced.getAttribute('aria-expanded').catch(() => '')) === 'true') await anysearchAdvanced.click();

    await toggleService(page, 'keenable');
    await page.locator('[data-backend-body="keenable"]').waitFor({ state: 'visible' });
    await page.waitForTimeout(300);
    await page.waitForFunction(
      () =>
        document.querySelector('[data-backend="keenable"]')?.getAttribute('data-open') === 'true' &&
        document.querySelector('[data-backend="anysearch"]')?.getAttribute('data-open') === 'false' &&
        document.querySelector('[data-backend-body="anysearch"]')?.getAttribute('aria-hidden') === 'true' &&
        (document.querySelector('[data-backend-body="anysearch"]')?.getBoundingClientRect().height ?? 999) <= 16,
    );
    const anyState = await page.evaluate(() => {
      const body = document.querySelector('[data-backend-body="anysearch"]');
      return {
        open: body?.getAttribute('data-open'),
        hidden: body?.getAttribute('aria-hidden'),
        inert: body?.hasAttribute('inert') ?? false,
        height: body?.getBoundingClientRect().height ?? -1,
      };
    });
    const anysearchClosed = anyState.open === 'false' && anyState.hidden === 'true' && anyState.inert && anyState.height <= 16;
    const advanced = page.locator('[data-backend-body="keenable"] [data-service-advanced="keenable"] [aria-expanded]').first();
    await advanced.scrollIntoViewIfNeeded().catch(() => undefined);
    await advanced.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-backend-body="keenable"] [data-service-advanced="keenable"] [aria-expanded]')
          ?.getAttribute('aria-expanded') === 'true',
    );
    await page.waitForTimeout(300);
    await page.waitForFunction(
      () =>
        (document
          .querySelector('[data-backend-body="keenable"] [data-service-advanced="keenable"] .dshws-subgroup')
          ?.getBoundingClientRect().height ?? 0) > 1,
    );
    const advancedFields = await page
      .locator('[data-backend-body="keenable"] [data-service-advanced="keenable"] .dshws-subgroup[data-open="true"] input:visible')
      .count();
    serviceStructure = switchChanged && anysearchStayedOpen && anysearchClosed && advancedFields > 0;
    console.log(
      evidenceLine(
        '戊 服务展开与独立开关',
        switchChanged ? 1 : 0,
        anysearchClosed ? 1 : 0,
        advancedFields,
        '开关独立生效，服务互斥展开，高级设置可展开',
      ),
    );
    await reportVerdict(page, '戊 服务展开与独立开关', serviceStructure, 'ui-smoke-fail-e.png');
  } catch (error) {
    await reportFailure(page, '戊 服务展开与独立开关', 'ui-smoke-fail-e.png', error);
  }
  results.push(serviceStructure);
  await reenter(page);

  let saveReload = false;
  try {
    const cloudSwitch = page.locator('[data-field="cloudFetchEnabled"] [role="switch"]');
    const original = await cloudSwitch.getAttribute('aria-checked');
    await cloudSwitch.click();
    const changed = await cloudSwitch.getAttribute('aria-checked');
    await clickSave(page);
    await reenter(page);
    const persisted = await cloudSwitch.getAttribute('aria-checked');
    await cloudSwitch.click();
    await clickSave(page);
    const restored = await cloudSwitch.getAttribute('aria-checked');
    saveReload = persisted === changed && persisted !== original && restored === original;
    console.log(
      evidenceLine(
        '己 保存后重载',
        persisted === changed ? 1 : 0,
        restored === original ? 1 : 0,
        saveReload ? 0 : 1,
        '云授权保存后重载保持，再恢复原值',
      ),
    );
    await reportVerdict(page, '己 保存后重载', saveReload, 'ui-smoke-fail-f.png');
  } catch (error) {
    await reportFailure(page, '己 保存后重载', 'ui-smoke-fail-f.png', error);
  }
  results.push(saveReload);

  let draftAndInvalid = false;
  try {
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
    await fillField(page, 'fastMaxFallbacks', '6');
    await waitSaveDisabled(page);
    const invalidMarked = (await page.locator('[data-field="fastMaxFallbacks"] input[aria-invalid="true"]').count()) === 1;
    await reenter(page);
    const invalidDiscarded = (await fieldValue()) === original;
    draftAndInvalid = draftReachedSave && discarded && invalidMarked && invalidDiscarded;
    console.log(
      evidenceLine(
        '庚 草稿与无效值',
        discarded ? 1 : 0,
        invalidMarked ? 1 : 0,
        invalidDiscarded ? 0 : 1,
        '未保存草稿重载后消失，无效值阻止保存且不落盘',
      ),
    );
    await reportVerdict(page, '庚 草稿与无效值', draftAndInvalid, 'ui-smoke-fail-g.png');
  } catch (error) {
    await reportFailure(page, '庚 草稿与无效值', 'ui-smoke-fail-g.png', error);
  }
  results.push(draftAndInvalid);

  let routingCounts = false;
  try {
    const countOf = (value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean).length;
    const orderValue = async (field) => {
      const input = page.locator(`[data-field="${field}"] input`).first();
      await input.waitFor({ state: 'visible' });
      return input.inputValue();
    };
    await openGlobalAdvanced(page);
    await openCard(page, 'fetch');
    await setFetchMode(page, '快速');
    await openGlobalAdvanced(page);
    await openCard(page, 'routing');
    await openGroup(page, 'routing', 'orders');
    await fillField(page, 'fetchOrder', 'http');
    const fast = await orderValue('fetchOrder');
    await setFetchMode(page, '干净');
    await fillField(page, 'cleanFetchOrder', 'keenable,http');
    const clean = await orderValue('cleanFetchOrder');
    await setFetchMode(page, '快速');
    const restored = await orderValue('fetchOrder');
    routingCounts = countOf(fast) === 1 && countOf(clean) === 2 && restored === fast;
    console.log('抓取顺序摘要', fast, '→', clean, '→', restored);
    await reportVerdict(page, '辛 抓取顺序', routingCounts, 'ui-smoke-fail-h.png');
  } catch (error) {
    await reportFailure(page, '辛 抓取顺序', 'ui-smoke-fail-h.png', error);
  }
  results.push(routingCounts);

  let foldDraft = false;
  try {
    await reenter(page);
    const disclosureOf = (id) => page.locator(`[data-backend="${id}"] .dshws-backend-disclosure`).first();
    const switchOf = (id) => page.locator(`[data-backend="${id}"] [role="switch"]`).first();
    const describedStatusOf = async (id) => {
      const serviceSwitch = switchOf(id);
      await serviceSwitch.focus();
      return serviceSwitch.evaluate((root) => {
        const ids = (root.getAttribute('aria-describedby') ?? '').split(/\s+/u).filter(Boolean);
        const targets = ids.map((targetId) => document.getElementById(targetId));
        const row = root.closest('[data-backend]');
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
    await page.waitForFunction(
      () => document.querySelector('[data-backend="anysearch"] .dshws-backend-disclosure')?.getAttribute('aria-expanded') === 'true',
    );
    await page.locator('[data-backend-body="anysearch"]').waitFor({ state: 'visible' });
    const keyboardOpenedAlone = (await anysearchSwitch.getAttribute('aria-checked')) === switchAtStart;
    await anysearchSwitch.focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(
      ([before]) => document.querySelector('[data-backend="anysearch"] [role="switch"]')?.getAttribute('aria-checked') !== before,
      [switchAtStart],
    );
    const switchDraft = await anysearchSwitch.getAttribute('aria-checked');
    const switchKeptFoldOpen =
      (await anysearchDisclosure.getAttribute('aria-expanded')) === 'true' &&
      (await page.locator('[data-backend-body="anysearch"]').isVisible());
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
    const advancedToggle = page.locator('[data-backend-body="anysearch"] [data-service-advanced="anysearch"] [aria-expanded]').first();
    const advancedExpanded = () =>
      page.evaluate(
        () =>
          document
            .querySelector('[data-backend-body="anysearch"] [data-service-advanced="anysearch"] [aria-expanded]')
            ?.getAttribute('aria-expanded') === 'true',
      );
    const openAdvancedByKeyboard = async () => {
      if (await advancedExpanded()) return;
      await advancedToggle.scrollIntoViewIfNeeded().catch(() => undefined);
      await advancedToggle.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-backend-body="anysearch"] [data-service-advanced="anysearch"] [aria-expanded]')
            ?.getAttribute('aria-expanded') === 'true',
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
        document.querySelector('[data-backend="keenable"] .dshws-backend-disclosure')?.getAttribute('aria-expanded') === 'true' &&
        document.querySelector('[data-backend="anysearch"] .dshws-backend-disclosure')?.getAttribute('aria-expanded') === 'false',
    );
    await disclosureOf('anysearch').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('[data-backend="anysearch"] .dshws-backend-disclosure')?.getAttribute('aria-expanded') === 'true',
    );
    await page.locator('[data-backend-body="anysearch"]').waitFor({ state: 'visible' });
    await openAdvancedByKeyboard();
    await page.waitForFunction(() => document.querySelector('[data-field="anysearchTag"] input')?.value === 'draftprobe');
    const draftAfterSwitch =
      (await tagInput.inputValue()) === 'draftprobe' && (await anysearchSwitch.getAttribute('aria-checked')) === switchDraft;
    await disclosureOf('anysearch').focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(
      () => document.querySelector('[data-backend="anysearch"] .dshws-backend-disclosure')?.getAttribute('aria-expanded') === 'false',
    );
    await disclosureOf('anysearch').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('[data-backend="anysearch"] .dshws-backend-disclosure')?.getAttribute('aria-expanded') === 'true',
    );
    await openAdvancedByKeyboard();
    const draftAfterRapidReopen =
      (await tagInput.inputValue()) === 'draftprobe' && (await anysearchSwitch.getAttribute('aria-checked')) === switchDraft;
    foldDraft = keyboardOpenedAlone && switchKeptFoldOpen && descriptionsLinked && draftAfterSwitch && draftAfterRapidReopen;
    console.log(
      evidenceLine(
        '壬 键盘折叠与草稿',
        keyboardOpenedAlone && switchKeptFoldOpen && descriptionsLinked ? 1 : 0,
        draftAfterSwitch ? 1 : 0,
        draftAfterRapidReopen ? 0 : 1,
        '键盘展开不改变开关，切换服务快速重开后未保存草稿仍在，开关描述指向本行状态',
      ),
    );
    await reportVerdict(page, '壬 键盘折叠与草稿', foldDraft, 'ui-smoke-fail-i.png');
    await reenter(page);
  } catch (error) {
    await reportFailure(page, '壬 键盘折叠与草稿', 'ui-smoke-fail-i.png', error);
  }
  results.push(foldDraft);
} finally {
  await browser.close();
}

process.exitCode = results.every(Boolean) && results.length === 9 ? 0 : 1;
