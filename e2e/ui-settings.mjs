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

async function enterSettings(page) {
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="插件"]') !== null ||
      [...document.querySelectorAll('button')].some(
        (button) => button.getAttribute('aria-label') === '关闭' || button.textContent.trim() === '继续',
      ),
  );
  await dismissGuide(page, true);
  await page.locator('button[aria-label="插件"]').click();
  await page.waitForTimeout(800);
  await dismissGuide(page, false);
  await scrollPluginList(page);
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'DSH-Reach'));
  try {
    await page.getByRole('button', { name: 'DSH-Reach', exact: true }).click();
  } catch {
    await page.evaluate(() => {
      const target = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'DSH-Reach');
      target?.click();
    });
  }
  await page.waitForFunction(() => {
    const settings = document.querySelector('[data-page="settings"]');
    return settings !== null && settings.getAttribute('aria-busy') !== 'true';
  });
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

async function expandField(page, field) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const input = page.locator(`[data-field="${field}"] input`);
    if (await input.isVisible().catch(() => false)) return;
    await page.evaluate((name) => {
      const root = document.querySelector(`[data-field="${name}"]`);
      const card = root?.closest('section');
      const toggles = card ? [...card.querySelectorAll('[aria-expanded="false"]')] : [];
      for (const toggle of toggles) toggle.click();
    }, field);
    await page.waitForTimeout(400);
  }
}

async function fillField(page, field, value) {
  await expandField(page, field);
  const input = page.locator(`[data-field="${field}"] input`);
  await input.waitFor({ state: 'visible' });
  await input.fill(value);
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
    const settingsCount = await page.locator('[data-page="settings"]').count();
    const busy = await page.evaluate(() => document.querySelector('[data-page="settings"]')?.getAttribute('aria-busy'));
    const backendCount = await page.locator('[data-backend]').count();
    smokeA = settingsCount === 1 && busy !== 'true' && backendCount === 15;
    console.log(
      evidenceLine('甲 设置页挂载', settingsCount, backendCount, busy === 'true' ? 1 : 0, '设置区=1 且后端=15 且 aria-busy 消失'),
    );
    console.log(`甲 设置页挂载：${smokeA ? '通过' : '失败'}`);
    if (!smokeA) await screenshot(page, 'ui-smoke-fail-a.png');
  } catch (error) {
    console.log(`甲 设置页挂载：失败（${safeMessage(error)}）`);
    await screenshot(page, 'ui-smoke-fail-a.png');
  }
  results.push(smokeA);

  let smokeB = false;
  try {
    await page.locator('[data-preset="easy"]').click();
    await clickSave(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await enterSettings(page);
    const easyChecked = await page.locator('[data-preset="easy"] input').isChecked();
    const failureCount = await page.locator('[data-save-failure]').count();
    smokeB = easyChecked && failureCount === 0;
    console.log(evidenceLine('乙 easy 档刷新保持', easyChecked ? 1 : 0, failureCount, 0, 'easy 仍选中 且 失败横幅=0'));
    console.log(`乙 easy 档刷新保持：${smokeB ? '通过' : '失败'}`);
    if (!smokeB) await screenshot(page, 'ui-smoke-fail-b.png');
  } catch (error) {
    console.log(`乙 easy 档刷新保持：失败（${safeMessage(error)}）`);
    await screenshot(page, 'ui-smoke-fail-b.png');
  }
  results.push(smokeB);

  let smokeC = false;
  let pageB;
  try {
    await fillField(page, 'qualityMaxEngines', '5');
    pageB = await context.newPage();
    await gotoLogin(pageB);
    await enterSettings(pageB);
    await fillField(pageB, 'requestTimeoutMs', '46000');
    await clickSave(pageB);
    const secondFailure = await pageB.locator('[data-save-failure]').count();
    await waitSaveEnabled(page);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-save-failure]').length >= 1);
    const conflictCount = await page.locator('[data-save-failure]').count();
    await fillField(page, 'qualityMaxEngines', '6');
    await page.waitForFunction(() => document.querySelectorAll('[data-save-failure]').length === 0);
    const clearedCount = await page.locator('[data-save-failure]').count();
    smokeC = secondFailure === 0 && conflictCount === 1 && clearedCount === 0;
    console.log(evidenceLine('丙 双页冲突与清零', conflictCount, clearedCount, secondFailure, '第二页保存无横幅、第一页冲突=1、改后=0'));
    console.log(`丙 双页冲突与清零：${smokeC ? '通过' : '失败'}`);
    if (!smokeC) await screenshot(page, 'ui-smoke-fail-c.png');
  } catch (error) {
    console.log(`丙 双页冲突与清零：失败（${safeMessage(error)}）`);
    await screenshot(page, 'ui-smoke-fail-c.png');
    if (pageB !== undefined) await screenshot(pageB, 'ui-smoke-fail-c-second.png');
  } finally {
    if (pageB !== undefined) await pageB.close().catch(() => undefined);
  }
  results.push(smokeC);
} finally {
  await browser.close();
}

process.exitCode = results.every(Boolean) && results.length === 3 ? 0 : 1;
