import type { Page } from 'playwright';

export interface BehaviorPage {
  readonly evaluate: Page['evaluate'];
  readonly waitForFunction: Page['waitForFunction'];
  readonly mouse: Pick<Page['mouse'], 'click'>;
  readonly keyboard: Pick<Page['keyboard'], 'press'>;
}

export interface UiBehaviorCheckResult {
  readonly name: string;
  readonly passed: boolean;
  readonly failures: readonly string[];
  readonly observations: readonly Record<string, unknown>[];
}

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}
interface NodeList<T> extends Iterable<T> {
  readonly length: number;
  readonly [index: number]: T;
}
interface Style {
  readonly display: string;
  readonly visibility: string;
  readonly overflowX: string;
  readonly overflowY: string;
}

interface ElementLike {
  readonly tagName: string;
  readonly className: string;
  readonly textContent: string | null;
  readonly hidden: boolean;
  readonly disabled: boolean;
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly parentElement: ElementLike | null;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  closest(selector: string): ElementLike | null;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): NodeList<ElementLike>;
  getBoundingClientRect(): Rect;
  getClientRects(): NodeList<Rect>;
  getAnimations(options?: { readonly subtree?: boolean }): readonly { readonly playState: string }[];
  focus(options?: { readonly preventScroll?: boolean }): void;
  contains(other: ElementLike | null): boolean;
}

interface DocumentLike {
  readonly activeElement: ElementLike | null;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): NodeList<ElementLike>;
  elementFromPoint(x: number, y: number): ElementLike | null;
  elementsFromPoint(x: number, y: number): NodeList<ElementLike>;
}

interface WindowLike {
  readonly innerWidth: number;
  readonly innerHeight: number;
  requestAnimationFrame(callback: (time: number) => void): number;
}

declare const document: DocumentLike;
declare const window: WindowLike;
declare function getComputedStyle(element: ElementLike): Style;

interface Hit {
  readonly selector: string;
  readonly rect: Rect;
  readonly center: { readonly x: number; readonly y: number };
  readonly within: boolean;
  readonly hitOwn: boolean;
  readonly hit: string;
  readonly stack: readonly string[];
  readonly clippers: readonly string[];
  readonly checked: string | null;
  readonly hidden: boolean;
  readonly disabled: boolean;
  readonly inert: boolean;
  readonly label: string;
  readonly display: string;
  readonly visibility: string;
}

interface Expectation {
  readonly visible: readonly string[];
  readonly hidden: readonly string[];
}

const ADVANCED_TOGGLE = '[aria-controls="dsh-reach-advanced"]';
const CLOUD_SWITCH = '[data-field="cloudFetchEnabled"] [role="switch"]';
const CLEAN_SWITCH = '[data-field="anysearchCleanContent"] [role="switch"]';
const FETCH_TRIGGER = '[data-field="fetchMode"] .dshws-field-control button';
const FOOTER = '.dshws-page > div > :last-child:has(> button)';
const SAVE_BUTTON = `${FOOTER} > button`;

function brief(hit: Hit | null): Record<string, unknown> | null {
  if (hit === null) return null;
  return {
    selector: hit.selector,
    rect: hit.rect,
    center: hit.center,
    within: hit.within,
    hitOwn: hit.hitOwn,
    hit: hit.hit,
    stack: hit.stack.slice(0, 5),
    clippers: hit.clippers.slice(0, 2),
    checked: hit.checked,
    disabled: hit.disabled,
    label: hit.label,
  };
}

function clickable(hit: Hit | null): boolean {
  return (
    hit !== null && hit.within && hit.hitOwn && !hit.hidden && !hit.inert && !hit.disabled && hit.rect.width > 0 && hit.rect.height > 0
  );
}

async function timed(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') return false;
    throw error;
  }
}

function done(name: string, failures: string[], observations: Record<string, unknown>[]): UiBehaviorCheckResult {
  const result: UiBehaviorCheckResult = { name, passed: failures.length === 0, failures, observations };
  console.log(`[ui-behavior] ${JSON.stringify(result)}`);
  return result;
}

async function frames(page: BehaviorPage, count = 2): Promise<void> {
  await page.evaluate(
    (total) =>
      new Promise<void>((resolve) => {
        let remaining = total;
        const step = () => {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else window.requestAnimationFrame(step);
        };
        window.requestAnimationFrame(step);
      }),
    count,
  );
}

async function ready(page: BehaviorPage): Promise<void> {
  await page.waitForFunction(
    () => {
      const root = document.querySelector('[data-page="settings"]');
      return root !== null && root.getAttribute('aria-busy') !== 'true';
    },
    undefined,
    { timeout: 15000 },
  );
  await frames(page);
}

async function inspect(page: BehaviorPage, selector: string, scope: 'root' | 'document' = 'root'): Promise<readonly Hit[]> {
  return page.evaluate(
    ({ targetSelector, targetScope }) => {
      const describe = (node: ElementLike | null): string => {
        if (node === null) return 'none';
        const tag = node.tagName.toLowerCase();
        const classes = String(node.className).trim().split(/\s+/u).filter(Boolean).slice(0, 2).join('.');
        return (classes === '' ? tag : `${tag}.${classes}`).slice(0, 80);
      };
      const root = document.querySelector('[data-page="settings"]');
      const nodes =
        targetScope === 'document' ? [...document.querySelectorAll(targetSelector)] : [...(root?.querySelectorAll(targetSelector) ?? [])];
      return nodes.map((target) => {
        const raw = target.getBoundingClientRect();
        const rect = { left: raw.left, top: raw.top, width: raw.width, height: raw.height };
        const hasBox = rect.width > 0 && rect.height > 0;
        const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        const stack = hasBox ? [...document.elementsFromPoint(center.x, center.y)].slice(0, 8) : [];
        const hit = hasBox ? document.elementFromPoint(center.x, center.y) : null;
        const clippers: string[] = [];
        if (target.getAttribute('role') === 'menuitem') {
          let ancestor = target.parentElement;
          while (ancestor !== null && clippers.length < 4) {
            const style = getComputedStyle(ancestor);
            const bounds = ancestor.getBoundingClientRect();
            const clippedX =
              style.overflowX !== 'visible' &&
              style.overflowX !== 'clip' &&
              (rect.left < bounds.left || rect.left + rect.width > bounds.left + bounds.width);
            const clippedY =
              style.overflowY !== 'visible' &&
              style.overflowY !== 'clip' &&
              (rect.top < bounds.top || rect.top + rect.height > bounds.top + bounds.height);
            if (clippedX || clippedY) clippers.push(`${describe(ancestor)} ${style.overflowX}/${style.overflowY}`);
            ancestor = ancestor.parentElement;
          }
        }
        const style = getComputedStyle(target);
        return {
          selector: targetSelector,
          rect,
          center,
          within:
            hasBox &&
            rect.left >= 0 &&
            rect.top >= 0 &&
            rect.left + rect.width <= window.innerWidth &&
            rect.top + rect.height <= window.innerHeight,
          hitOwn: hit !== null && (hit === target || target.contains(hit)),
          hit: describe(hit),
          stack: stack.map(describe),
          clippers,
          checked: target.getAttribute('aria-checked'),
          hidden: target.hidden,
          disabled: target.disabled || target.hasAttribute('disabled') || target.getAttribute('aria-disabled') === 'true',
          inert: target.closest('[inert]') !== null,
          label: (target.textContent ?? target.getAttribute('aria-label') ?? '').trim().slice(0, 80),
          display: style.display,
          visibility: style.visibility,
        };
      });
    },
    { targetSelector: selector, targetScope: scope },
  );
}

async function inspectOne(page: BehaviorPage, selector: string, scope: 'root' | 'document' = 'root'): Promise<Hit | null> {
  return (await inspect(page, selector, scope))[0] ?? null;
}

async function menuItems(page: BehaviorPage): Promise<readonly Hit[]> {
  return (await inspect(page, '[role="menuitem"]', 'document')).filter(
    (hit) => hit.display !== 'none' && hit.visibility !== 'hidden' && hit.rect.width > 0 && hit.rect.height > 0,
  );
}

async function scroll(page: BehaviorPage, target: string | number): Promise<boolean> {
  const moved = await page.evaluate((wanted) => {
    const root = document.querySelector('[data-page="settings"]');
    if (root === null) return false;
    let container = root.parentElement;
    while (container !== null) {
      const style = getComputedStyle(container);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') break;
      container = container.parentElement;
    }
    if (container === null) return false;
    if (wanted === 'bottom') {
      container.scrollTop = container.scrollHeight;
      return true;
    }
    if (typeof wanted === 'number') {
      container.scrollTop = wanted;
      return true;
    }
    const element = root.querySelector(wanted);
    if (element === null) return false;
    const bounds = container.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    container.scrollTop += rect.top + rect.height / 2 - (bounds.top + container.clientHeight / 2);
    return true;
  }, target);
  if (moved) await frames(page);
  return moved;
}

async function safeClick(page: BehaviorPage, hit: Hit | null, label: string, failures: string[]): Promise<boolean> {
  if (hit === null || !clickable(hit)) {
    failures.push(`${label}: ${JSON.stringify(brief(hit))}`);
    return false;
  }
  await page.mouse.click(hit.center.x, hit.center.y);
  await frames(page);
  return true;
}

async function clickSelector(page: BehaviorPage, selector: string, label: string, failures: string[]): Promise<Hit | null> {
  await scroll(page, selector);
  const hit = await inspectOne(page, selector);
  return (await safeClick(page, hit, label, failures)) ? hit : null;
}

async function focusSelector(page: BehaviorPage, selector: string): Promise<boolean> {
  return page.evaluate((targetSelector) => {
    const target = document.querySelector('[data-page="settings"]')?.querySelector(targetSelector) ?? null;
    if (
      target === null ||
      target.closest('[hidden]') !== null ||
      target.closest('[inert]') !== null ||
      target.disabled ||
      target.hasAttribute('disabled')
    ) {
      return false;
    }
    target.focus({ preventScroll: true });
    return document.activeElement === target;
  }, selector);
}

async function waitMenus(page: BehaviorPage, count: number, timeout = 4000): Promise<boolean> {
  return timed(() =>
    page.waitForFunction(
      (wanted) =>
        [...document.querySelectorAll('[role="menuitem"]')].filter((node) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        }).length === wanted,
      count,
      { timeout },
    ),
  );
}

async function waitChecked(page: BehaviorPage, selector: string, expected: string, timeout = 2500): Promise<boolean> {
  return timed(() =>
    page.waitForFunction(
      ({ targetSelector, wanted }) =>
        document.querySelector('[data-page="settings"]')?.querySelector(targetSelector)?.getAttribute('aria-checked') === wanted,
      { targetSelector: selector, wanted: expected },
      { timeout },
    ),
  );
}

async function keyboardRestore(page: BehaviorPage, selector: string, expected: string): Promise<boolean> {
  if (!(await focusSelector(page, selector))) return false;
  await page.keyboard.press('Space');
  return waitChecked(page, selector, expected);
}

async function ensureAdvanced(page: BehaviorPage, failures: string[]): Promise<boolean> {
  const state = await page.evaluate(() => {
    const toggle = document.querySelector('[data-page="settings"]')?.querySelector('[aria-controls="dsh-reach-advanced"]') ?? null;
    const body = document.querySelector('#dsh-reach-advanced');
    return {
      expanded: toggle?.getAttribute('aria-expanded') === 'true',
      open: body?.getAttribute('data-open') === 'true',
      inert: body?.hasAttribute('inert') ?? true,
    };
  });
  if (state.expanded && state.open && !state.inert) return true;
  if (!(await clickSelector(page, ADVANCED_TOGGLE, 'global advanced toggle', failures))) return false;
  const opened = await timed(() =>
    page.waitForFunction(
      () => {
        const body = document.querySelector('#dsh-reach-advanced');
        return (
          body?.getAttribute('data-open') === 'true' &&
          !body.hasAttribute('inert') &&
          body.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running')
        );
      },
      undefined,
      { timeout: 5000 },
    ),
  );
  if (!opened) failures.push('global advanced did not settle open');
  return opened;
}

async function ensureCard(page: BehaviorPage, card: string, failures: string[]): Promise<boolean> {
  const selector = `#dsh-reach-advanced-tab-${card}`;
  const selected = await page.evaluate(
    (targetSelector) =>
      document.querySelector('[data-page="settings"]')?.querySelector(targetSelector)?.getAttribute('aria-selected') === 'true',
    selector,
  );
  if (selected) return true;
  if (!(await clickSelector(page, selector, `advanced tab ${card}`, failures))) return false;
  const active = await timed(() =>
    page.waitForFunction(
      (targetSelector) =>
        document.querySelector('[data-page="settings"]')?.querySelector(targetSelector)?.getAttribute('aria-selected') === 'true',
      selector,
      { timeout: 4000 },
    ),
  );
  if (!active) failures.push(`advanced tab ${card} did not become active`);
  return active;
}

async function searchMode(page: BehaviorPage): Promise<string | null> {
  return page.evaluate(() => {
    const id =
      document
        .querySelector('[data-page="settings"]')
        ?.querySelector('[data-field="searchMode"] [role="tab"][aria-selected="true"]')
        ?.getAttribute('id') ?? '';
    const prefix = 'dsh-reach-search-mode-';
    return id.startsWith(prefix) ? id.slice(prefix.length) : null;
  });
}

async function selectSearchMode(page: BehaviorPage, mode: string, failures: string[]): Promise<boolean> {
  if ((await searchMode(page)) === mode) return true;
  if (!(await clickSelector(page, `#dsh-reach-search-mode-${mode}`, `search mode ${mode}`, failures))) return false;
  const selected = await timed(() =>
    page.waitForFunction(
      (wanted) =>
        document
          .querySelector('[data-page="settings"]')
          ?.querySelector('[data-field="searchMode"] [role="tab"][aria-selected="true"]')
          ?.getAttribute('id') === `dsh-reach-search-mode-${wanted}`,
      mode,
      { timeout: 4000 },
    ),
  );
  if (!selected) failures.push(`search mode ${mode} did not become selected`);
  return selected;
}

async function openFetchMenu(page: BehaviorPage, failures: string[]): Promise<boolean> {
  if (!(await ensureAdvanced(page, failures)) || !(await ensureCard(page, 'fetch', failures))) return false;
  await scroll(page, FETCH_TRIGGER);
  if (!(await focusSelector(page, FETCH_TRIGGER))) {
    failures.push('fetch mode trigger is not keyboard-focusable');
    return false;
  }
  await page.keyboard.press('Enter');
  if (!(await waitMenus(page, 2))) {
    failures.push('fetch mode menu did not open by keyboard');
    return false;
  }
  return true;
}

async function closeFetchMenu(page: BehaviorPage, failures: string[]): Promise<void> {
  await page.keyboard.press('Escape');
  if (!(await waitMenus(page, 0))) failures.push('fetch mode menu did not close by Escape');
}

async function fetchLabels(page: BehaviorPage, failures: string[]): Promise<readonly string[]> {
  if (!(await openFetchMenu(page, failures))) return [];
  const labels = (await menuItems(page)).map((item) => item.label);
  await closeFetchMenu(page, failures);
  return labels;
}

async function selectFetchMode(
  page: BehaviorPage,
  label: string,
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<boolean> {
  if (!(await openFetchMenu(page, failures))) return false;
  const trigger = await inspectOne(page, FETCH_TRIGGER);
  if (trigger?.label === label) {
    await closeFetchMenu(page, failures);
    return true;
  }
  const labels = (await menuItems(page)).map((item) => item.label);
  const index = labels.indexOf(label);
  if (index < 0) {
    failures.push(`fetch mode label ${JSON.stringify(label)} missing from ${JSON.stringify(labels)}`);
    await closeFetchMenu(page, failures);
    return false;
  }
  await page.keyboard.press('Home');
  for (let step = 0; step < index; step += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const closed = await waitMenus(page, 0);
  const after = await inspectOne(page, FETCH_TRIGGER);
  const selected = closed && after?.label === label;
  observations.push({ name: 'fetch-mode-keyboard', from: trigger?.label ?? null, to: label, selected });
  if (!selected) {
    failures.push(`fetch mode keyboard selection failed from ${JSON.stringify(trigger?.label ?? '')} to ${JSON.stringify(label)}`);
    if (!closed) await closeFetchMenu(page, failures);
  }
  return selected;
}

async function toggleSwitch(
  page: BehaviorPage,
  selector: string,
  label: string,
  hit: Hit | null,
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<{ readonly original: string | null; readonly changed: boolean }> {
  const original = hit?.checked ?? null;
  if (hit === null || !clickable(hit) || original === null) {
    failures.push(`${label} is not pointer-operable ${JSON.stringify(brief(hit))}`);
    return { original, changed: false };
  }
  const expected = original === 'true' ? 'false' : 'true';
  await page.mouse.click(hit.center.x, hit.center.y);
  const changed = await waitChecked(page, selector, expected);
  const after = await inspectOne(page, selector);
  observations.push({ name: `${label}-click`, expected, checked: after?.checked ?? null, changed });
  if (!changed) failures.push(`${label} did not toggle: expected=${expected} actual=${after?.checked ?? null}`);
  return { original, changed };
}

async function restoreSwitch(
  page: BehaviorPage,
  selector: string,
  original: string,
  label: string,
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<void> {
  const current = await inspectOne(page, selector);
  if (current?.checked === original) return;
  if (!(await safeClick(page, current, `${label} restore`, failures))) {
    failures.push(`${label} restore center is not pointer-hittable ${JSON.stringify(brief(current))}`);
    await keyboardRestore(page, selector, original);
  } else if (!(await waitChecked(page, selector, original))) {
    const final = await inspectOne(page, selector);
    failures.push(`${label} did not restore: expected=${original} actual=${final?.checked ?? null}`);
    await keyboardRestore(page, selector, original);
  }
  const final = await inspectOne(page, selector);
  observations.push({ name: `${label}-restored`, expected: original, checked: final?.checked ?? null });
}

async function checkFields(
  page: BehaviorPage,
  stage: string,
  expectation: Expectation,
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<void> {
  const specs = [
    ...expectation.visible.map((key) => ({ key, visible: true })),
    ...expectation.hidden.map((key) => ({ key, visible: false })),
  ];
  const states = await page.evaluate((items) => {
    const root = document.querySelector('[data-page="settings"]');
    return items.map((spec) => {
      const field = root?.querySelector(`[data-field="${spec.key}"]`) ?? null;
      if (field === null) {
        return {
          key: spec.key,
          expected: spec.visible,
          missing: true,
          hidden: false,
          rects: 0,
          rect: { left: 0, top: 0, width: 0, height: 0 },
          hiddenAncestor: false,
          inertAncestor: false,
          controlType: null,
          display: null,
          visibility: null,
          disabled: true,
          focused: false,
          focusInside: false,
        };
      }
      const raw = field.getBoundingClientRect();
      const rect = { left: raw.left, top: raw.top, width: raw.width, height: raw.height };
      const control = field.querySelector('[role="switch"], input');
      const style = control === null ? null : getComputedStyle(control);
      if (control !== null) control.focus({ preventScroll: true });
      return {
        key: spec.key,
        expected: spec.visible,
        missing: false,
        hidden: field.hidden,
        rects: field.getClientRects().length,
        rect,
        hiddenAncestor: field.closest('[hidden]') !== null,
        inertAncestor: field.closest('[inert]') !== null,
        controlType:
          control === null ? null : (control.getAttribute('type') ?? control.getAttribute('role') ?? control.tagName.toLowerCase()),
        display: style?.display ?? null,
        visibility: style?.visibility ?? null,
        disabled:
          control === null || control.disabled || control.hasAttribute('disabled') || control.getAttribute('aria-disabled') === 'true',
        focused: control !== null && document.activeElement === control,
        focusInside: field.contains(document.activeElement),
      };
    });
  }, specs);
  const stageFailures = states.flatMap((state) => {
    if (state.missing) return [`${stage} ${state.key}: field is missing`];
    const bad = state.expected
      ? state.hidden ||
        state.rects === 0 ||
        state.rect.width <= 0 ||
        state.rect.height <= 0 ||
        state.hiddenAncestor ||
        state.inertAncestor ||
        state.controlType === null ||
        state.controlType === 'hidden' ||
        state.display === 'none' ||
        state.visibility !== 'visible' ||
        state.disabled ||
        !state.focused
      : !state.hidden || state.rects !== 0 || state.rect.width !== 0 || state.rect.height !== 0 || state.focused || state.focusInside;
    return bad ? [`${stage} ${state.key}: expected=${state.expected ? 'visible' : 'hidden'} ${JSON.stringify(state)}`] : [];
  });
  failures.push(...stageFailures);
  observations.push({ name: stage, checked: states.length, failed: stageFailures.length });
}

async function collapseAdvanced(page: BehaviorPage, failures: string[], observations: Record<string, unknown>[]): Promise<void> {
  const expanded = await page.evaluate(
    () =>
      document
        .querySelector('[data-page="settings"]')
        ?.querySelector('[aria-controls="dsh-reach-advanced"]')
        ?.getAttribute('aria-expanded') === 'true',
  );
  if (expanded) await clickSelector(page, ADVANCED_TOGGLE, 'global advanced collapse', failures);
  const settled = await timed(() =>
    page.waitForFunction(
      () => {
        const body = document.querySelector('#dsh-reach-advanced');
        return (
          body?.getAttribute('data-open') === 'false' &&
          body.hasAttribute('inert') &&
          body.getBoundingClientRect().height === 0 &&
          body.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running')
        );
      },
      undefined,
      { timeout: 5000 },
    ),
  );
  const collapsed = await page.evaluate(() => {
    const toggle = document.querySelector('[data-page="settings"]')?.querySelector('[aria-controls="dsh-reach-advanced"]') ?? null;
    const body = document.querySelector('#dsh-reach-advanced');
    if (body === null) return null;
    const focusTarget = body.querySelector('button, input, [role="switch"]');
    if (focusTarget !== null) focusTarget.focus({ preventScroll: true });
    const menus = [...document.querySelectorAll('[role="menuitem"]')].filter((node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    }).length;
    return {
      expanded: toggle?.getAttribute('aria-expanded'),
      dataOpen: body.getAttribute('data-open'),
      inert: body.hasAttribute('inert'),
      ariaHidden: body.getAttribute('aria-hidden'),
      height: body.getBoundingClientRect().height,
      visibility: getComputedStyle(body).visibility,
      menus,
      focusedInside: body.contains(document.activeElement),
    };
  });
  observations.push({ name: 'advanced-collapsed', settled, collapsed });
  if (
    !settled ||
    collapsed === null ||
    collapsed.expanded !== 'false' ||
    collapsed.dataOpen !== 'false' ||
    !collapsed.inert ||
    collapsed.ariaHidden !== 'true' ||
    collapsed.height !== 0 ||
    collapsed.visibility !== 'hidden' ||
    collapsed.menus !== 0 ||
    collapsed.focusedInside
  ) {
    failures.push(`global advanced collapse failed ${JSON.stringify({ settled, collapsed })}`);
  }
}

export async function checkFetchModeMenuAccess(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  if (!(await ensureAdvanced(page, failures)) || !(await ensureCard(page, 'fetch', failures))) {
    return done('fetch-mode-menu-access', failures, observations);
  }
  const trigger = await clickSelector(page, FETCH_TRIGGER, 'fetch mode trigger', failures);
  if (trigger === null) return done('fetch-mode-menu-access', failures, observations);
  if (!(await waitMenus(page, 2))) {
    failures.push(`fetch mode menu did not open from ${JSON.stringify(trigger.label)}`);
    return done('fetch-mode-menu-access', failures, observations);
  }
  await frames(page);
  const items = await menuItems(page);
  const target = items.find((item) => item.label !== trigger.label) ?? null;
  observations.push({ name: 'fetch-menu', before: trigger.label, labels: items.map((item) => item.label), target: brief(target) });
  if (target === null) {
    failures.push(`fetch mode has no non-current option after ${JSON.stringify(trigger.label)}`);
    await closeFetchMenu(page, failures);
    return done('fetch-mode-menu-access', failures, observations);
  }
  if (!clickable(target)) {
    failures.push(`fetch mode option ${JSON.stringify(target.label)} is not pointer-hittable ${JSON.stringify(brief(target))}`);
    await page.keyboard.press('Escape');
    const closed = await waitMenus(page, 0);
    const after = await inspectOne(page, FETCH_TRIGGER);
    observations.push({ name: 'fetch-menu-closed-without-click', closed, label: after?.label ?? null });
    if (!closed) failures.push('fetch mode menu did not close by Escape');
    if (after?.label !== trigger.label)
      failures.push(`fetch mode changed without a valid pointer click: ${JSON.stringify(after?.label ?? null)}`);
    return done('fetch-mode-menu-access', failures, observations);
  }
  await page.mouse.click(target.center.x, target.center.y);
  const closed = await waitMenus(page, 0);
  const selected = await inspectOne(page, FETCH_TRIGGER);
  observations.push({ name: 'fetch-menu-selection', target: target.label, label: selected?.label ?? null, closed });
  if (!closed || selected?.label !== target.label) {
    failures.push(
      `fetch mode pointer selection failed: expected=${JSON.stringify(target.label)} actual=${JSON.stringify(selected?.label ?? null)} closed=${closed}`,
    );
    if (!closed) await closeFetchMenu(page, failures);
  }
  if (selected?.label !== trigger.label) {
    const reopened = await clickSelector(page, FETCH_TRIGGER, 'fetch mode trigger restore', failures);
    if (reopened === null || !(await waitMenus(page, 2))) {
      failures.push(`fetch mode menu did not reopen to restore ${JSON.stringify(trigger.label)}`);
      await page.keyboard.press('Escape');
      return done('fetch-mode-menu-access', failures, observations);
    }
    const original = (await menuItems(page)).find((item) => item.label === trigger.label) ?? null;
    if (original === null || !clickable(original)) {
      failures.push(
        `fetch mode restore option ${JSON.stringify(trigger.label)} is not pointer-hittable ${JSON.stringify(brief(original))}`,
      );
      await page.keyboard.press('Escape');
      await waitMenus(page, 0);
      return done('fetch-mode-menu-access', failures, observations);
    }
    await page.mouse.click(original.center.x, original.center.y);
    const restoreClosed = await waitMenus(page, 0);
    const restored = await inspectOne(page, FETCH_TRIGGER);
    observations.push({ name: 'fetch-menu-restore', expected: trigger.label, label: restored?.label ?? null, closed: restoreClosed });
    if (!restoreClosed || restored?.label !== trigger.label) {
      failures.push(
        `fetch mode restore failed: expected=${JSON.stringify(trigger.label)} actual=${JSON.stringify(restored?.label ?? null)} closed=${restoreClosed}`,
      );
      if (!restoreClosed) await page.keyboard.press('Escape');
    }
  }
  return done('fetch-mode-menu-access', failures, observations);
}

export async function checkVisibleControlsAndSaveBar(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  if (!(await scroll(page, CLOUD_SWITCH))) failures.push('cloud switch could not be scrolled into view');
  const cloud = await inspectOne(page, CLOUD_SWITCH);
  const cloudToggle = await toggleSwitch(page, CLOUD_SWITCH, 'cloud switch', cloud, failures, observations);
  try {
    if ((await inspectOne(page, CLEAN_SWITCH)) === null) {
      const choice = await clickSelector(page, '[data-service-choice="anysearch"]', 'AnySearch service choice', failures);
      if (choice !== null) {
        const present = await timed(() =>
          page.waitForFunction(
            (selector) => document.querySelector('[data-page="settings"]')?.querySelector(selector) !== null,
            CLEAN_SWITCH,
            { timeout: 4000 },
          ),
        );
        if (!present) failures.push('AnySearch clean-content switch did not appear');
      }
    }
    const geometry = await page.evaluate((footerSelector) => {
      const root = document.querySelector('[data-page="settings"]');
      const footer = document.querySelector(footerSelector);
      if (root === null || footer === null) return null;
      let container = root.parentElement;
      while (container !== null) {
        const style = getComputedStyle(container);
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') break;
        container = container.parentElement;
      }
      if (container === null) return null;
      return {
        top: container.getBoundingClientRect().top,
        clientHeight: container.clientHeight,
        scrollTop: container.scrollTop,
        maxScrollTop: Math.max(0, container.scrollHeight - container.clientHeight),
        footerHeight: footer.getBoundingClientRect().height,
      };
    }, FOOTER);
    if (geometry === null) {
      failures.push('settings scroll container or savebar footer is missing');
    } else {
      const bandCenter = geometry.top + geometry.clientHeight - geometry.footerHeight / 2;
      const candidates = [
        { key: 'cloudFetchEnabled', selector: CLOUD_SWITCH, hit: await inspectOne(page, CLOUD_SWITCH) },
        { key: 'anysearchCleanContent', selector: CLEAN_SWITCH, hit: await inspectOne(page, CLEAN_SWITCH) },
      ].map(({ key, selector, hit }) => {
        const visible =
          hit !== null &&
          !hit.hidden &&
          !hit.inert &&
          hit.display !== 'none' &&
          hit.visibility !== 'hidden' &&
          hit.rect.width > 0 &&
          hit.rect.height > 0;
        const scrollTop = visible ? geometry.scrollTop + hit.center.y - bandCenter : 0;
        return { key, selector, visible, reachable: visible && scrollTop >= 0 && scrollTop <= geometry.maxScrollTop, scrollTop };
      });
      const chosen = candidates[0]?.reachable === true ? candidates[0] : candidates[1]?.reachable === true ? candidates[1] : null;
      observations.push({ name: 'savebar-band', bandCenter, chosen, candidates });
      if (chosen === null) {
        failures.push(`no anchored switch can naturally reach the historical savebar band ${JSON.stringify(candidates)}`);
      } else {
        await scroll(page, chosen.scrollTop);
        const aligned = await inspectOne(page, chosen.selector);
        const footer = await inspectOne(page, FOOTER, 'document');
        const distance = aligned === null ? null : aligned.center.y - bandCenter;
        observations.push({ name: 'savebar-band-target', key: chosen.key, distance, target: brief(aligned), footer: brief(footer) });
        if (aligned === null || distance === null || Math.abs(distance) > 1.5) {
          failures.push(`savebar band target ${chosen.key} is not aligned: distance=${distance}`);
        } else if (!clickable(aligned)) {
          failures.push(
            `savebar band target ${chosen.key} is not pointer-operable ${JSON.stringify({ target: brief(aligned), footer: brief(footer), distance })}`,
          );
        } else {
          const bandToggle = await toggleSwitch(page, chosen.selector, `savebar band ${chosen.key}`, aligned, failures, observations);
          if (bandToggle.changed && bandToggle.original !== null) {
            await restoreSwitch(page, chosen.selector, bandToggle.original, `savebar band ${chosen.key}`, failures, observations);
          }
        }
      }
    }
    await scroll(page, 'bottom');
    const save = await inspectOne(page, SAVE_BUTTON, 'document');
    const focusable =
      save !== null && !save.disabled
        ? await page.evaluate((selector) => {
            const button = document.querySelector(selector);
            if (button === null) return false;
            button.focus({ preventScroll: true });
            return document.activeElement === button;
          }, SAVE_BUTTON)
        : false;
    observations.push({ name: 'savebar-end', save: brief(save), focusable });
    const needsCloudRestore = cloudToggle.changed && cloudToggle.original !== null;
    if (save === null || !save.within || !save.hitOwn || (needsCloudRestore && (!focusable || save.disabled))) {
      failures.push(`save button is not reachable at document end ${JSON.stringify({ save: brief(save), focusable })}`);
    }
  } finally {
    if (cloudToggle.changed && cloudToggle.original !== null) {
      if (!(await scroll(page, CLOUD_SWITCH))) failures.push('cloud switch could not be scrolled into view for restore');
      await restoreSwitch(page, CLOUD_SWITCH, cloudToggle.original, 'cloud switch', failures, observations);
    }
  }
  return done('visible-controls-savebar', failures, observations);
}

export async function checkHiddenFieldConsistency(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  if (!(await ensureAdvanced(page, failures))) return done('hidden-field-consistency', failures, observations);
  const originalSearch = await searchMode(page);
  if (originalSearch === null) failures.push('selected search mode is missing');
  const fetchCard = await ensureCard(page, 'fetch', failures);
  const originalFetch = fetchCard ? ((await inspectOne(page, FETCH_TRIGGER))?.label ?? null) : null;
  if (originalFetch === null) failures.push('selected fetch mode is missing');

  const searchHidden = ['officialDocsEnabled', 'newsFreshnessEnabled', 'qualityMaxEngines', 'qualityExcludedProviders'];
  const searchStages: readonly { readonly name: string; readonly mode: string; readonly expect: Expectation }[] = [
    { name: 'search-auto-1', mode: 'auto', expect: { visible: ['fastMaxFallbacks'], hidden: searchHidden } },
    { name: 'search-quality', mode: 'quality', expect: { visible: searchHidden, hidden: ['fastMaxFallbacks'] } },
    { name: 'search-auto-2', mode: 'auto', expect: { visible: ['fastMaxFallbacks'], hidden: searchHidden } },
  ];
  if (await ensureCard(page, 'search', failures)) {
    for (const stage of searchStages) {
      if (await selectSearchMode(page, stage.mode, failures)) await checkFields(page, stage.name, stage.expect, failures, observations);
    }
  }

  const labels = await fetchLabels(page, failures);
  if (labels.length !== 2) failures.push(`expected two fetch mode options, got ${JSON.stringify(labels)}`);
  const fetchStages: readonly {
    readonly name: string;
    readonly search: string;
    readonly fetchIndex: 0 | 1;
    readonly expect: Expectation;
  }[] = [
    {
      name: 'fetch-auto-fast',
      search: 'auto',
      fetchIndex: 0,
      expect: {
        visible: [],
        hidden: ['enrichEnabled', 'enrichTopN', 'enrichSummaryMinChars', 'enrichSummaryMaxChars', 'cleanExtractProviders'],
      },
    },
    {
      name: 'fetch-auto-clean',
      search: 'auto',
      fetchIndex: 1,
      expect: {
        visible: ['cleanExtractProviders'],
        hidden: ['enrichEnabled', 'enrichTopN', 'enrichSummaryMinChars', 'enrichSummaryMaxChars'],
      },
    },
    {
      name: 'fetch-quality-clean',
      search: 'quality',
      fetchIndex: 1,
      expect: {
        visible: ['enrichEnabled', 'enrichTopN', 'enrichSummaryMinChars', 'enrichSummaryMaxChars', 'cleanExtractProviders'],
        hidden: [],
      },
    },
    {
      name: 'fetch-quality-fast',
      search: 'quality',
      fetchIndex: 0,
      expect: {
        visible: ['enrichEnabled', 'enrichTopN', 'enrichSummaryMinChars', 'enrichSummaryMaxChars'],
        hidden: ['cleanExtractProviders'],
      },
    },
  ];
  for (const stage of fetchStages) {
    const searchOk = await selectSearchMode(page, stage.search, failures);
    const fetchLabel = labels[stage.fetchIndex] ?? null;
    const fetchOk = fetchLabel !== null && (await selectFetchMode(page, fetchLabel, failures, observations));
    const cardOk = await ensureCard(page, 'fetch', failures);
    if (searchOk && fetchOk && cardOk) await checkFields(page, stage.name, stage.expect, failures, observations);
  }

  for (const [index, stage] of ['routing-fast', 'routing-clean'].entries()) {
    const fetchLabel = labels[index] ?? null;
    const fetchOk = fetchLabel !== null && (await selectFetchMode(page, fetchLabel, failures, observations));
    const cardOk = await ensureCard(page, 'routing', failures);
    if (fetchOk && cardOk) {
      await checkFields(
        page,
        stage,
        index === 0 ? { visible: ['fetchOrder'], hidden: ['cleanFetchOrder'] } : { visible: ['cleanFetchOrder'], hidden: ['fetchOrder'] },
        failures,
        observations,
      );
    }
  }

  if (originalSearch !== null) await selectSearchMode(page, originalSearch, failures);
  if (originalFetch !== null) await selectFetchMode(page, originalFetch, failures, observations);
  await collapseAdvanced(page, failures, observations);
  return done('hidden-field-consistency', failures, observations);
}
