import type { WebContext, WebScreen } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { ConfigForm, PluginCtx } from '../src/client/host.ts';
import { dshTest, openDshSettings, reopenDshSettings, saveSettings, type DshSession } from './support/dsh.ts';

type Session = { context: WebContext; dsh: DshSession; screen: WebScreen };
type Scenario = 'empty' | 'configured' | 'throw' | 'refuse' | 'writeFailure' | 'clearFailure';
type Activity = {
  reads: string[][];
  peakReads: number;
  writes: string[];
  saved: string[];
  peakWrites: number;
  removals: string[];
  readsBeforeRemoval: number[];
  mutations: string[][];
  snapshots: number;
};

type PageElement = {
  closest(selector: string): PageElement | null;
  matches(selector: string): boolean;
};

type PageEvent = { target: PageElement | null };

type PageMutation = { type: string; attributeName: string | null; target: PageElement };

type PageObserver = {
  observe(target: unknown, options: { attributes: boolean; subtree: boolean; attributeFilter: readonly string[] }): void;
  disconnect(): void;
};

type PageDocument = {
  body: unknown;
  addEventListener(type: string, listener: (event: PageEvent) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (event: PageEvent) => void, capture: boolean): void;
};

type ToggleMeasurement = {
  sequence: number;
  durations: number[];
  pendingAt: number | null;
  onClick?: (event: PageEvent) => void;
  observer?: PageObserver;
};

const services = ['zhihu', 'anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai'];
const zhihuRefs = Array.from({ length: 8 }, (_, index) => (index === 0 ? 'ZHIHU_API_KEY' : 'ZHIHU_API_KEY_' + (index + 1)));
const activity = (browser: WebScreen) => browser.evaluate<Activity>('globalThis.settingsActivity');
const slot = (browser: WebScreen, index: number) => browser.locator('[data-secret="zhihu:' + index + '"]');
const input = (browser: WebScreen, index: number) => browser.locator('[data-secret="zhihu:' + index + '"] input');
const save = (browser: WebScreen) => browser.locator('[data-page="settings"]').getByRole('button', { name: /^(保存|Save)$/u });

async function openSettings({ context, dsh, screen }: Session, scenario: Scenario) {
  await context.addInitScript((mode) => {
    type Registration = { id: string; factory(require: unknown): { apply(ctx: PluginCtx): void } };
    type Loader = { load(registration: Registration): void };
    const log: Activity = {
      reads: [],
      peakReads: 0,
      writes: [],
      saved: [],
      peakWrites: 0,
      removals: [],
      readsBeforeRemoval: [],
      mutations: [],
      snapshots: 0,
    };
    Object.assign(globalThis, { settingsActivity: log });
    const configured = new Set<string>();
    if (mode === 'clearFailure') {
      configured.add('ZHIHU_API_KEY');
      configured.add('ZHIHU_API_KEY_2');
    }
    let reading = 0;
    let writing = 0;
    const credentials: PluginCtx['remote']['credentials'] = {
      async describe(refs) {
        log.reads.push([...refs]);
        log.peakReads = Math.max(log.peakReads, ++reading);
        await Promise.resolve();
        reading -= 1;
        if (refs.includes('CRAWL4AI_API_KEY_5')) {
          if (mode === 'throw') throw new Error('credential service disconnected');
          if (mode === 'refuse') return { ok: false };
        }
        const full = mode === 'configured' || mode === 'throw' || mode === 'refuse';
        return { ok: true, value: Object.fromEntries(refs.map((ref) => [ref, { configured: full || configured.has(ref) }])) };
      },
      async set(ref, value) {
        log.writes.push(ref);
        log.peakWrites = Math.max(log.peakWrites, ++writing);
        await Promise.resolve();
        writing -= 1;
        if (mode === 'writeFailure' && log.writes.length === 3) return { ok: false };
        if (value !== 'fixture-' + ref) return { ok: false };
        configured.add(ref);
        log.saved.push(ref);
        return { ok: true };
      },
      async unset(ref) {
        log.readsBeforeRemoval.push(log.reads.length);
        log.removals.push(ref);
        if (mode === 'clearFailure' && log.removals.length === 2) return { ok: false };
        return { ok: configured.delete(ref) };
      },
    };
    function observeForm(form: ConfigForm): ConfigForm {
      return {
        getSnapshot() {
          log.snapshots += 1;
          return form.getSnapshot();
        },
        subscribe: (listener) => form.subscribe(listener),
        mutate(operations, revision) {
          log.mutations.push(operations.map((operation) => operation.path.join('.')));
          return form.mutate(operations, revision);
        },
      };
    }
    function observePlugin(registration: Registration) {
      const factory = registration.factory;
      registration.factory = (require) => {
        const plugin = factory(require);
        const apply = plugin.apply;
        plugin.apply = (ctx) => {
          const configForms = { get: (name: string) => observeForm(ctx.configForms.get(name)) };
          return apply.call(
            plugin,
            new Proxy(ctx, {
              get(target, key) {
                if (key === 'remote') return { credentials };
                if (key === 'configForms') return configForms;
                return Reflect.get(target, key);
              },
            }),
          );
        };
        return plugin;
      };
    }
    Object.defineProperty(globalThis, '__ModuleLoader__', {
      configurable: true,
      set(loader: Loader) {
        let load = loader.load;
        Object.defineProperty(loader, 'load', {
          configurable: true,
          get: () => load,
          set(next: Loader['load']) {
            load = (registration) => {
              if (registration.id === '@qikairo7/dsh-reach') observePlugin(registration);
              next.call(loader, registration);
            };
          },
        });
        Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, writable: true, value: loader });
      },
    });
  }, scenario);
  await openDshSettings(screen, dsh);
  await expect.poll(async () => (await activity(screen)).reads.length).toBe(2);
  const choice = screen.locator('[data-service-choice="zhihu"]');
  const back = screen.locator('[data-service-back="true"]').first();
  if (await back.isVisible()) await back.click();
  await expect(choice).toBeVisible();
  await choice.click();
  await expect(slot(screen, 1)).toBeVisible();
}

async function fillKeys(browser: WebScreen) {
  const add = browser.locator('[data-key-block="zhihu"]').getByRole('button', { name: /^(添加 Key|Add key)$/u });
  for (const [index, ref] of zhihuRefs.entries()) {
    if (index > 0) await add.click();
    await input(browser, index + 1).fill('fixture-' + ref);
  }
  await expect(add).toHaveCount(0);
  await expect(save(browser)).toBeEnabled();
  await save(browser).click();
}

async function expectSaved(browser: WebScreen, index: number) {
  await expect(slot(browser, index)).toContainText(new RegExp('Key ' + index + ' (已配置|is configured)', 'u'));
  await expect(input(browser, index)).toHaveCount(0);
}

async function expectEmptySlot(browser: WebScreen, index: number) {
  await expect(input(browser, index)).toBeVisible();
  await expect(browser.locator('[data-secret="zhihu:' + index + '"] .dshws-key-unsaved')).toHaveCount(0);
}

dshTest.describe('设置页凭据操作', () => {
  dshTest('逐个写入八个槽位，全部成功后隐藏输入值', async ({ context, dsh, screen }) => {
    const browser = screen;
    await openSettings({ context, dsh, screen }, 'empty');
    await fillKeys(browser);
    await expect(save(screen)).toBeDisabled();
    for (let index = 1; index <= 8; index += 1) await expectSaved(browser, index);
    expect(await activity(browser)).toMatchObject({ writes: zhihuRefs, saved: zhihuRefs, peakWrites: 1, removals: [], mutations: [] });
  });

  dshTest('第三个槽位写入失败后停止，重试只提交剩余六项', { tags: ['good'] }, async ({ context, dsh, screen }) => {
    const browser = screen;
    await openSettings({ context, dsh, screen }, 'writeFailure');
    await fillKeys(browser);
    await expect(browser.locator('[data-save-failure]')).toBeVisible();
    await expect(save(screen)).toBeEnabled();
    await expectSaved(browser, 1);
    await expectSaved(browser, 2);
    for (let index = 3; index <= 8; index += 1) {
      await expect(input(browser, index)).toBeVisible();
      await expect(slot(browser, index)).toContainText(/未保存|Not saved/u);
    }
    expect(await activity(browser)).toMatchObject({ writes: zhihuRefs.slice(0, 3), saved: zhihuRefs.slice(0, 2), peakWrites: 1 });
    await save(screen).click();
    await expect(save(screen)).toBeDisabled();
    await expect(browser.locator('[data-save-failure], [data-key-conflict]')).toHaveCount(0);
    for (let index = 1; index <= 8; index += 1) await expectSaved(browser, index);
    expect(await activity(browser)).toMatchObject({
      writes: [...zhihuRefs.slice(0, 3), ...zhihuRefs.slice(2)],
      saved: zhihuRefs,
      peakWrites: 1,
    });
  });

  dshTest('批量清除中途失败后刷新状态，重试只清除失败项', { tags: ['smoke', 'good'] }, async ({ context, dsh, screen }) => {
    const browser = screen;
    await openSettings({ context, dsh, screen }, 'clearFailure');
    await expectSaved(browser, 1);
    await expectSaved(browser, 2);
    const clear = browser.locator('[data-key-block="zhihu"]').getByRole('button', { name: /^(标记清除|Mark for clearing)$/u });
    await clear.click();
    for (const index of [1, 2]) await expect(slot(browser, index)).toContainText(/待清除|Pending removal/u);
    const initial = await activity(browser);
    expect(initial.removals).toEqual([]);
    await save(screen).click();
    await expect(browser.locator('[data-save-failure]')).toBeVisible();
    await expect(save(screen)).toBeEnabled();
    await expect(slot(browser, 1)).toContainText(/未配置|Not configured/u);
    await expect(slot(browser, 2)).toContainText(/待清除|Pending removal/u);
    const failed = await activity(browser);
    expect(failed.removals).toEqual(zhihuRefs.slice(0, 2));
    expect(failed.readsBeforeRemoval).toEqual([4, 4]);
    expect(failed.reads).toEqual([...initial.reads, ...initial.reads, ...initial.reads]);
    await save(screen).click();
    await expect(save(screen)).toBeDisabled();
    await expect(browser.locator('[data-save-failure], [data-key-conflict]')).toHaveCount(0);
    await expect(slot(browser, 1)).toContainText(/未配置|Not configured/u);
    await expect(slot(browser, 2)).toHaveCount(0);
    await expect(clear).toHaveCount(0);
    const retried = await activity(browser);
    expect(retried.removals).toEqual([zhihuRefs[0], zhihuRefs[1], zhihuRefs[1]]);
    expect(retried.readsBeforeRemoval).toEqual([4, 4, 8]);
    expect(retried).toMatchObject({ writes: [], mutations: [] });
  });
});

dshTest.describe('设置页草稿', () => {
  dshTest('单槽校验、移除、撤销和离开页面均不写入密钥', async ({ context, dsh, screen }) => {
    const browser = screen;
    await openSettings({ context, dsh, screen }, 'clearFailure');
    const first = slot(browser, 1);
    const remove = first.getByRole('button', { name: /^(移除|Remove)$/u });
    await remove.click();
    await expect(first).toContainText(/待清除|Pending removal/u);
    await expectEmptySlot(browser, 1);
    await expect(save(screen)).toBeEnabled();
    await first.getByRole('button', { name: /^(撤销|Undo)$/u }).click();
    await expectSaved(browser, 1);
    await expect(save(screen)).toBeDisabled();
    const add = browser.locator('[data-key-block="zhihu"]').getByRole('button', { name: /^(添加 Key|Add key)$/u });
    await add.click();
    const field = input(browser, 3);
    await expectEmptySlot(browser, 3);
    await expect(save(screen)).toBeDisabled();
    await field.fill('first');
    await expect(slot(browser, 3)).toContainText(/未保存|Not saved/u);
    await expect(save(screen)).toBeEnabled();
    await field.fill('one two');
    await expect(slot(browser, 3)).toContainText(/每个输入框填一个 Key|One key per box/u);
    await expect(save(screen)).toBeDisabled();
    await slot(browser, 3)
      .getByRole('button', { name: /^(移除|Remove)$/u })
      .click();
    await expect(slot(browser, 3)).toHaveCount(0);
    await add.click();
    await expectEmptySlot(browser, 3);
    await field.fill('second');
    await expect(save(screen)).toBeEnabled();
    await browser.locator('[data-plugin-scroll-list] [data-plugin-package]:not([data-selected]) > button[aria-label]').first().click();
    await expect(browser.locator('[data-page="settings"] [data-service-choice="zhihu"]')).toHaveCount(0);
    await screen
      .getByRole('navigation', { name: /^(插件导航|Plugin navigation)$/u })
      .getByRole('button', { name: /^DSH-Reach$/u })
      .click();
    const choice = browser.locator('[data-service-choice="zhihu"]');
    const back = browser.locator('[data-service-back="true"]').first();
    if (await back.isVisible()) await back.click();
    await expect(choice).toBeVisible();
    await choice.click();
    await expectSaved(browser, 1);
    await expectSaved(browser, 2);
    await add.click();
    await expectEmptySlot(browser, 3);
    await expect(save(screen)).toBeDisabled();
    expect(await activity(browser)).toMatchObject({ writes: [], removals: [], mutations: [] });
  });
});

dshTest.describe('设置页凭据读取', () => {
  for (const mode of ['configured', 'throw', 'refuse'] as const) {
    const title = {
      configured: '两批并发读取八个来源的全部 64 个槽位',
      throw: '末批读取抛出异常时仍显示前 60 个已配置槽位',
      refuse: '末批读取被拒绝时仍显示前 60 个已配置槽位',
    }[mode];
    dshTest(title, { tags: mode === 'configured' ? ['good'] : [] }, async ({ context, dsh, screen }) => {
      const browser = screen;
      await openSettings({ context, dsh, screen }, mode);
      const { reads, peakReads } = await activity(browser);
      expect(peakReads).toBe(2);
      expect(reads.map((batch) => batch.length)).toEqual([60, 4]);
      const expected = services.flatMap((service) => {
        const base = service.toUpperCase() + '_API_KEY';
        return [base, ...[2, 3, 4, 5, 6, 7, 8].map((n) => base + '_' + n)];
      });
      expect(reads.flat().sort()).toEqual(expected.sort());
      const warning = browser.locator('[data-page="settings"] .dshws-page-alert');
      if (mode === 'configured') await expect(warning).toHaveCount(0);
      else await expect(warning).toContainText(/凭据状态读取失败|credential status could not be read/u);
      for (const service of services) {
        if (service !== 'zhihu') {
          const back = browser.locator('[data-service-back]');
          if (await back.isVisible()) await back.click();
          const choice = browser.locator('[data-service-choice="' + service + '"]');
          await expect(choice).toBeVisible();
          await choice.click();
        }
        await expect(browser.locator('[data-service-detail="' + service + '"]')).toBeVisible();
        if ((await browser.locator('[data-service-row="' + service + '"]').getAttribute('data-key-tier')) === 'optional') {
          await browser.locator('[data-service-advanced-toggle="' + service + '"]').click();
        }
        const block = browser.locator('[data-key-block="' + service + '"]');
        await expect(block).toBeVisible();
        const count = mode !== 'configured' && service === 'crawl4ai' ? 4 : 8;
        const slots = browser.locator('[data-key-block="' + service + '"] [data-secret]');
        await expect(slots).toHaveCount(count);
        await expect(slots).toContainText(
          Array.from({ length: count }, (_, i) => new RegExp('Key ' + (i + 1) + ' (已配置|is configured)', 'u')),
        );
      }
      await expect(save(screen)).toBeDisabled();
      expect(await activity(browser)).toMatchObject({ reads, writes: [], removals: [], mutations: [] });
    });
  }
});

dshTest.describe('设置页渲染与保存', () => {
  dshTest('设置控件连续切换 100 次，每次都在 250 ms 内反映到页面', async ({ context, dsh, screen }) => {
    const browser = screen;
    await openSettings({ context, dsh, screen }, 'configured');
    await expectSaved(browser, 8);
    await expect(browser.locator('[data-service-row]')).toHaveCount(10);
    const toggle = browser.locator('[aria-controls="dsh-reach-advanced"]');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await browser.evaluate(() => {
      const page = globalThis as unknown as {
        document: PageDocument;
        MutationObserver: new (callback: (records: PageMutation[]) => void) => PageObserver;
        performance: { now(): number };
        dshReachToggleMeasurement?: ToggleMeasurement;
      };
      const state: ToggleMeasurement = { sequence: 0, durations: [], pendingAt: null };
      const selector = '[aria-controls="dsh-reach-advanced"]';
      const onClick = (event: PageEvent) => {
        const target = event.target;
        if (target === null) return;
        if (target.closest(selector) === null) return;
        state.pendingAt = page.performance.now();
      };
      const observer = new page.MutationObserver((records) => {
        for (const record of records) {
          if (record.type !== 'attributes' || record.attributeName !== 'aria-expanded') continue;
          if (!record.target.matches(selector)) continue;
          if (state.pendingAt === null) continue;
          state.durations.push(page.performance.now() - state.pendingAt);
          state.pendingAt = null;
          state.sequence += 1;
        }
      });
      state.onClick = onClick;
      state.observer = observer;
      page.document.addEventListener('click', onClick, true);
      observer.observe(page.document.body, { attributes: true, subtree: true, attributeFilter: ['aria-expanded'] });
      page.dshReachToggleMeasurement = state;
      return null;
    });
    try {
      const durations: number[] = [];
      for (let index = 0; index < 100; index += 1) {
        await toggle.click();
        const expanded = await browser.evaluate<string | null>(() => {
          const page = globalThis as unknown as {
            document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null };
          };
          return page.document.querySelector('[aria-controls="dsh-reach-advanced"]')?.getAttribute('aria-expanded') ?? null;
        });
        if (expanded !== String(index % 2 === 0)) throw new Error('设置控件展开状态未按预期切换');
        await expect
          .poll(
            () =>
              browser.evaluate<number>(() => {
                const page = globalThis as unknown as { dshReachToggleMeasurement?: ToggleMeasurement };
                return page.dshReachToggleMeasurement?.sequence ?? 0;
              }),
            { timeout: 1000, intervals: [1, 5, 10, 25] },
          )
          .toBe(index + 1);
        const duration = await browser.evaluate<number | null, number>((expectedSequence) => {
          const page = globalThis as unknown as { dshReachToggleMeasurement?: ToggleMeasurement };
          const measurement = page.dshReachToggleMeasurement;
          return measurement?.durations[expectedSequence - 1] ?? null;
        }, index + 1);
        if (duration === null) throw new Error('页面未记录设置控件时延');
        durations.push(duration);
      }
      expect(Math.max(...durations)).toBeLessThan(250);
      await expectSaved(browser, 8);
      await expect(save(screen)).toBeDisabled();
    } finally {
      await browser.evaluate(() => {
        const page = globalThis as unknown as { document: PageDocument; dshReachToggleMeasurement?: ToggleMeasurement };
        const measurement = page.dshReachToggleMeasurement;
        if (measurement?.onClick !== undefined) page.document.removeEventListener('click', measurement.onClick, true);
        measurement?.observer?.disconnect();
        delete page.dshReachToggleMeasurement;
        return null;
      });
    }
  });

  dshTest('撤销后恢复原并行引擎数，保存后重新打开仍显示新值', async ({ context, dsh, screen }) => {
    const browser = screen;
    await openSettings({ context, dsh, screen }, 'empty');
    const selected = browser.locator('[data-field="searchMode"] [aria-selected="true"]');
    const originalMode = await selected.getAttribute('id');
    if (!originalMode || !/^dsh-reach-search-mode-(auto|fast|quality)$/u.test(originalMode)) throw new Error('无法识别当前搜索模式');
    const deep = screen.getByRole('tab', { name: /^(深度|Deep)$/u });
    const toggle = browser.locator('[aria-controls="dsh-reach-advanced"]');
    const field = browser.locator('#dsh-reach-qualityMaxEngines');
    const undo = browser.locator('[data-field="qualityMaxEngines"]').getByRole('button', { name: /^(撤销|Undo)$/u });
    await deep.click();
    await toggle.click();
    const originalValue = await field.inputValue();
    try {
      await field.fill('3');
      await save(screen).click();
      await expect(save(screen)).toBeDisabled();
      await expect(field).toHaveValue('3');
      await expect(undo).toHaveCount(0);
      const before = await activity(browser);
      await field.fill('4');
      await expect(field).toHaveValue('4');
      await expect(save(screen)).toBeEnabled();
      await undo.click();
      await expect(field).toHaveValue('3');
      await expect(save(screen)).toBeDisabled();
      expect((await activity(browser)).mutations).toEqual(before.mutations);
      await field.fill('5');
      await save(screen).click();
      await expect(save(screen)).toBeDisabled();
      await expect(undo).toHaveCount(0);
      await expect(field).toHaveValue('5');
      expect((await activity(browser)).mutations).toEqual([...before.mutations, ['qualityMaxEngines']]);
      await browser.reload();
      await reopenDshSettings(screen);
      await expect(deep).toHaveAttribute('aria-selected', 'true');
      await toggle.click();
      await expect(field).toHaveValue('5');
      await expect(undo).toHaveCount(0);
      await expect(save(screen)).toBeDisabled();
    } finally {
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await deep.click();
      await field.fill(originalValue);
      await browser.locator('#' + originalMode).click();
      await saveSettings(screen);
      await expect(save(screen)).toBeDisabled();
      await expect(selected).toHaveAttribute('id', originalMode);
      await expect(field).toHaveValue(originalValue);
      await browser.locator('#' + originalMode).press('ArrowRight');
      await expect(selected).not.toHaveAttribute('id', originalMode);
      await selected.press('ArrowLeft');
      await expect(selected).toHaveAttribute('id', originalMode);
    }
  });
});
