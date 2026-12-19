import type { Page } from 'playwright';

export interface BehaviorPage {
  readonly evaluate: Page['evaluate'];
  readonly waitForFunction: Page['waitForFunction'];
  readonly mouse: Pick<Page['mouse'], 'click'>;
  readonly keyboard: Pick<Page['keyboard'], 'press'>;
  readonly setViewportSize: Page['setViewportSize'];
}

export interface UiBehaviorCheckResult {
  readonly name: string;
  readonly passed: boolean;
  readonly failures: readonly string[];
  readonly observations: readonly Record<string, unknown>[];
}

export interface HoverVisualSample {
  readonly backgroundColor: string;
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly runningAnimations: number;
}

export interface HoverTransitionResult {
  readonly changed: boolean;
  readonly layoutStable: boolean;
  readonly frames: number;
  readonly rest: HoverVisualSample;
  readonly hover: HoverVisualSample;
}

export interface EvaluationBridgeTarget {
  addInitScript(script: { content: string }): Promise<unknown>;
}

export interface EvaluationContextFactory<Options, Context extends EvaluationBridgeTarget> {
  newContext(options?: Options): Promise<Context>;
}

export const TSX_EVALUATION_BRIDGE_SOURCE =
  'Object.defineProperty(globalThis, "__name", { value: function (target) { return target; }, configurable: true, writable: true });';

export async function installTsxEvaluationBridge(context: EvaluationBridgeTarget): Promise<void> {
  await context.addInitScript({ content: TSX_EVALUATION_BRIDGE_SOURCE });
}

export async function createSettingsContext<Options, Context extends EvaluationBridgeTarget>(
  browser: EvaluationContextFactory<Options, Context>,
  options?: Options,
): Promise<Context> {
  const context = await browser.newContext(options);
  await installTsxEvaluationBridge(context);
  return context;
}

function sameHoverRect(left: HoverVisualSample['rect'], right: HoverVisualSample['rect']): boolean {
  return (
    Math.abs(left.left - right.left) <= 0.5 &&
    Math.abs(left.top - right.top) <= 0.5 &&
    Math.abs(left.width - right.width) <= 0.5 &&
    Math.abs(left.height - right.height) <= 0.5
  );
}

function hoverVisualKey(sample: HoverVisualSample): string {
  return `${sample.backgroundColor}|${sample.rect.left}|${sample.rect.top}|${sample.rect.width}|${sample.rect.height}`;
}

export async function measureHoverTransition(
  rest: HoverVisualSample,
  read: () => HoverVisualSample | Promise<HoverVisualSample>,
  nextFrame: () => Promise<void>,
  stableFrames = 2,
  maxFrames = 120,
): Promise<HoverTransitionResult> {
  let current = await read();
  let lastKey = hoverVisualKey(current);
  let stable = 0;
  for (let frame = 1; frame <= maxFrames; frame += 1) {
    await nextFrame();
    current = await read();
    const key = hoverVisualKey(current);
    if (current.runningAnimations === 0 && key === lastKey) stable += 1;
    else stable = 0;
    lastKey = key;
    if (current.runningAnimations === 0 && stable >= stableFrames) {
      return {
        changed: current.backgroundColor !== rest.backgroundColor,
        layoutStable: sameHoverRect(rest.rect, current.rect),
        frames: frame,
        rest,
        hover: current,
      };
    }
  }
  throw new Error(`hover visual state did not settle within ${maxFrames} frames`);
}

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}
interface LayoutBox extends Rect {
  readonly right: number;
  readonly bottom: number;
}
export interface LongErrorGeometry {
  readonly viewportWidth: number;
  readonly root: LayoutBox & { readonly scrollWidth: number; readonly clientWidth: number };
  readonly field: LayoutBox;
  readonly input: LayoutBox & { readonly valueLength: number };
  readonly message: LayoutBox & { readonly scrollWidth: number; readonly clientWidth: number; readonly lineHeight: number };
  readonly undo: LayoutBox;
  readonly saveBar: LayoutBox;
  readonly saveButton: LayoutBox;
  readonly clipped: readonly string[];
}
interface NodeList<T> extends Iterable<T> {
  readonly length: number;
  readonly [index: number]: T;
}
interface Style {
  readonly display: string;
  readonly visibility: string;
  readonly opacity: string;
  readonly fontSize: string;
  readonly fontWeight: string;
  readonly fontFamily: string;
  readonly lineHeight: string;
  readonly overflowX: string;
  readonly overflowY: string;
}

interface ElementLike {
  readonly tagName: string;
  readonly className: string;
  readonly textContent: string | null;
  readonly hidden: boolean;
  readonly disabled: boolean;
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly value?: string;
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
  dispatchEvent(event: DispatchEventLike): boolean;
}

interface DispatchEventLike {
  readonly type: string;
}

interface DocumentLike {
  readonly activeElement: ElementLike | null;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): NodeList<ElementLike>;
  getElementById(id: string): ElementLike | null;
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
declare const Event: { new (type: string, init?: { readonly bubbles?: boolean }): DispatchEventLike };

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
  readonly ariaHidden: boolean;
  readonly label: string;
  readonly display: string;
  readonly visibility: string;
  readonly opacity: string;
  readonly role: string | null;
  readonly saveFailure: boolean;
  readonly rootContains: boolean;
  readonly fontSize: string;
  readonly fontWeight: string;
  readonly fontFamily: string;
  readonly lineHeight: string;
}

interface Expectation {
  readonly visible: readonly string[];
  readonly hidden: readonly string[];
}

interface NumericDescriptionState {
  readonly id: string;
  readonly text: string;
  readonly visible: boolean;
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
    rootContains: hit.rootContains,
    fontSize: hit.fontSize,
    fontWeight: hit.fontWeight,
    fontFamily: hit.fontFamily,
    lineHeight: hit.lineHeight,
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

export function auditLongErrorGeometry(geometry: LongErrorGeometry): readonly string[] {
  const failures: string[] = [];
  const tolerance = 0.5;
  if (geometry.viewportWidth <= 0 || geometry.root.width <= 0 || geometry.root.height <= 0) {
    failures.push('viewport or settings root has no measurable width');
  }
  if (geometry.root.left < -tolerance || geometry.root.right > geometry.viewportWidth + tolerance) {
    failures.push(
      `settings root exceeds viewport: left=${geometry.root.left} right=${geometry.root.right} viewport=${geometry.viewportWidth}`,
    );
  }
  if (geometry.root.scrollWidth > geometry.root.clientWidth + 1) {
    failures.push(`settings root scrolls horizontally: scrollWidth=${geometry.root.scrollWidth} clientWidth=${geometry.root.clientWidth}`);
  }
  const leftBoundary = Math.max(0, geometry.root.left);
  const rightBoundary = Math.min(geometry.viewportWidth, geometry.root.right);
  const boxes: readonly [string, LayoutBox][] = [
    ['field', geometry.field],
    ['input', geometry.input],
    ['error message', geometry.message],
    ['undo button', geometry.undo],
    ['save bar', geometry.saveBar],
    ['save button', geometry.saveButton],
  ];
  for (const [label, box] of boxes) {
    if (box.width <= 0 || box.height <= 0) failures.push(`${label} has no measurable box: ${JSON.stringify(box)}`);
    if (box.left < leftBoundary - tolerance || box.right > rightBoundary + tolerance) {
      failures.push(`${label} exceeds settings width: left=${box.left} right=${box.right} bounds=${leftBoundary}-${rightBoundary}`);
    }
    if (box.left < -tolerance || box.right > geometry.viewportWidth + tolerance) {
      failures.push(`${label} exceeds viewport: left=${box.left} right=${box.right} viewport=${geometry.viewportWidth}`);
    }
  }
  if (geometry.input.valueLength <= 0) failures.push('long input value was not retained');
  if (geometry.message.scrollWidth > geometry.message.clientWidth + 1) {
    failures.push(
      `error message scrolls horizontally: scrollWidth=${geometry.message.scrollWidth} clientWidth=${geometry.message.clientWidth}`,
    );
  }
  if (geometry.message.height <= geometry.message.lineHeight + tolerance) {
    failures.push(`long error message did not wrap: height=${geometry.message.height} lineHeight=${geometry.message.lineHeight}`);
  }
  if (geometry.clipped.length > 0) failures.push(`content is horizontally clipped by ancestors: ${geometry.clipped.join(', ')}`);
  return failures;
}

async function frames(page: BehaviorPage, count = 2): Promise<void> {
  await page.evaluate(
    (total) =>
      new Promise<void>((resolve) => {
        let remaining = total;
        function step(): void {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else window.requestAnimationFrame(step);
        }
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
          ariaHidden: target.closest('[aria-hidden="true"]') !== null,
          label: (target.textContent ?? target.getAttribute('aria-label') ?? '').trim().slice(0, 80),
          display: style.display,
          visibility: style.visibility,
          opacity: style.opacity,
          role: target.getAttribute('role'),
          saveFailure: target.hasAttribute('data-save-failure'),
          rootContains: root !== null && root.contains(target),
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          fontFamily: style.fontFamily,
          lineHeight: style.lineHeight,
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

export async function checkSaveConflictInActionArea(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  await frames(page);
  const messages = await inspect(page, '[data-save-failure], [role="alert"]');
  const message = messages[0] ?? null;
  observations.push({
    name: 'save-conflict-message',
    count: messages.length,
    message: brief(message),
    role: message?.role ?? null,
    saveFailure: message?.saveFailure ?? false,
  });
  if (messages.length !== 1) failures.push(`real save conflict message count expected 1 actual ${messages.length}`);
  if (message === null || message.role !== 'alert' || !message.saveFailure) {
    failures.push(`save conflict message must be role=alert with data-save-failure ${JSON.stringify(brief(message))}`);
  }
  if (
    message === null ||
    message.label === '' ||
    message.rect.width <= 0 ||
    message.rect.height <= 0 ||
    message.hidden ||
    message.inert ||
    message.ariaHidden ||
    message.display === 'none' ||
    message.visibility !== 'visible' ||
    Number(message.opacity) <= 0 ||
    !message.within ||
    !message.hitOwn
  ) {
    failures.push(`save conflict message is not visibly in viewport ${JSON.stringify(brief(message))}`);
  }
  const action = await inspectOne(page, SAVE_BUTTON, 'document');
  observations.push({ name: 'save-action', action: brief(action) });
  if (!clickable(action)) failures.push(`save action is not visibly reachable ${JSON.stringify(brief(action))}`);
  if (message !== null && action !== null) {
    const gap = Math.max(
      action.rect.top - (message.rect.top + message.rect.height),
      message.rect.top - (action.rect.top + action.rect.height),
      0,
    );
    const tolerance = Math.max(action.rect.height, message.rect.height) * 2;
    observations.push({ name: 'save-conflict-adjacency', gap, tolerance });
    if (gap > tolerance) failures.push(`save conflict message is not adjacent to save action: gap=${gap} tolerance=${tolerance}`);
  }
  return done('save-conflict-action-area', failures, observations);
}

export async function checkConflictUndoClearsFailure(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  const fieldSelector = '[data-field="fastMaxFallbacks"]';
  const expectedValue = '5';
  await ready(page);
  const beforeFailures = await inspect(page, '[data-save-failure]');
  const beforeAlerts = await inspect(page, '[role="alert"][data-save-failure]');
  const beforeSave = await inspectOne(page, SAVE_BUTTON, 'document');
  observations.push({
    name: 'conflict-before-undo',
    failures: beforeFailures.map(brief),
    alerts: beforeAlerts.map(brief),
    save: brief(beforeSave),
  });
  if (beforeFailures.length !== 1 || beforeAlerts.length !== 1) {
    failures.push(`real conflict before undo expected one failure and one alert actual ${beforeFailures.length}/${beforeAlerts.length}`);
  }
  if (!clickable(beforeSave)) failures.push(`save action is not enabled before conflict undo ${JSON.stringify(brief(beforeSave))}`);
  if (!(await scroll(page, fieldSelector))) failures.push('conflict field could not be scrolled into view for undo');
  await frames(page);
  const undoButtons = (await inspect(page, `${fieldSelector} button`)).filter(
    (hit) => hit.label.includes('撤销') || hit.label.toLocaleLowerCase('en-US').includes('undo'),
  );
  const undo = undoButtons[0] ?? null;
  observations.push({ name: 'conflict-undo-control', count: undoButtons.length, undo: brief(undo) });
  if (undoButtons.length !== 1) failures.push(`conflict field undo count expected 1 actual ${undoButtons.length}`);
  if (!(await safeClick(page, undo, 'conflict field undo', failures))) {
    return done('conflict-undo-clears-failure', failures, observations);
  }
  const settled = await timed(() =>
    page.waitForFunction(
      ({ targetField, targetValue }) => {
        const input = document.querySelector(`${targetField} input`);
        const save = document.querySelector('.dshws-page > div > :last-child:has(> button) > button');
        return (
          document.querySelectorAll('[data-save-failure]').length === 0 &&
          document.querySelectorAll('[role="alert"][data-save-failure]').length === 0 &&
          save?.disabled === true &&
          input?.value === targetValue
        );
      },
      { targetField: fieldSelector, targetValue: expectedValue },
      { timeout: 4000 },
    ),
  );
  const after = await page.evaluate((targetField) => {
    const input = document.querySelector(`${targetField} input`);
    const save = document.querySelector('.dshws-page > div > :last-child:has(> button) > button');
    return {
      failureCount: document.querySelectorAll('[data-save-failure]').length,
      alertFailureCount: document.querySelectorAll('[role="alert"][data-save-failure]').length,
      saveDisabled: save?.disabled ?? null,
      inputValue: input?.value ?? null,
    };
  }, fieldSelector);
  observations.push({ name: 'conflict-after-undo', settled, ...after });
  if (
    !settled ||
    after.failureCount !== 0 ||
    after.alertFailureCount !== 0 ||
    after.saveDisabled !== true ||
    after.inputValue !== expectedValue
  ) {
    failures.push(`conflict undo did not clear failure and restore stored value ${JSON.stringify({ settled, after })}`);
  }
  return done('conflict-undo-clears-failure', failures, observations);
}

export async function checkLongErrorContainment(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const previous = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  await page.setViewportSize({ width: 1728, height: 980 });
  try {
    return await runLongErrorContainment(page);
  } finally {
    await page.setViewportSize(previous);
  }
}

async function runLongErrorContainment(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  const fieldSelector = '[data-field="fetchOrder"]';
  const longValue = `dsh138${'X'.repeat(180)}`;
  const isUndoLabel = (label: string) => label.includes('撤销') || label.toLocaleLowerCase('en-US').includes('undo');
  await ready(page);
  if (!(await ensureAdvanced(page, failures))) return done('long-error-containment', failures, observations);
  if (!(await ensureCard(page, 'routing', failures))) return done('long-error-containment', failures, observations);
  if (!(await scroll(page, fieldSelector))) {
    failures.push('fetchOrder could not be scrolled into view');
    return done('long-error-containment', failures, observations);
  }
  await frames(page);
  const initial = await page.evaluate((targetSelector) => {
    const field = document.querySelector('[data-page="settings"]')?.querySelector(targetSelector) ?? null;
    const input = field?.querySelector('input') ?? null;
    return {
      present: field !== null && input !== null,
      hidden: field?.hidden ?? true,
      length: input?.value?.length ?? 0,
      value: input?.value ?? '',
    };
  }, fieldSelector);
  observations.push({
    name: 'long-error-initial',
    present: initial.present,
    hidden: initial.hidden,
    length: initial.length,
  });
  if (!initial.present || initial.hidden || initial.length === 0) {
    failures.push(`fetchOrder input was not ready for a long invalid value ${JSON.stringify({ ...initial, value: undefined })}`);
    return done('long-error-containment', failures, observations);
  }
  const edited = await page.evaluate(
    ({ targetSelector, nextValue }) => {
      const input = document.querySelector('[data-page="settings"]')?.querySelector(`${targetSelector} input`) ?? null;
      if (input === null) return false;
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value');
      if (descriptor === undefined || typeof descriptor.set !== 'function') return false;
      descriptor.set.call(input, nextValue);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    },
    { targetSelector: fieldSelector, nextValue: longValue },
  );
  const marked =
    edited &&
    (await timed(() =>
      page.waitForFunction(
        ({ targetSelector, expectedLength }) => {
          const field = document.querySelector('[data-page="settings"]')?.querySelector(targetSelector) ?? null;
          const input = field?.querySelector('input') ?? null;
          const message = field?.querySelector('p[id$="-message"]') ?? null;
          const save = document.querySelector('.dshws-page > div > :last-child:has(> button) > button');
          const undoPresent = [...(field?.querySelectorAll('button') ?? [])].some((button) => {
            const label = (button.textContent ?? '').trim().toLocaleLowerCase('en-US');
            return label.includes('撤销') || label.includes('undo');
          });
          return (
            input?.getAttribute('aria-invalid') === 'true' &&
            (input.value?.length ?? 0) === expectedLength &&
            message !== null &&
            (message.textContent?.length ?? 0) > expectedLength &&
            undoPresent &&
            save?.disabled === true
          );
        },
        { targetSelector: fieldSelector, expectedLength: longValue.length },
        { timeout: 5000 },
      ),
    ));
  observations.push({ name: 'long-error-marked', edited, marked, length: longValue.length });
  if (!marked) failures.push('long unbroken fetchOrder did not expose its invalid input, full error, undo and disabled save');
  if (await scroll(page, fieldSelector)) await frames(page);
  const geometry = await page.evaluate((targetSelector): LongErrorGeometry | null => {
    const tolerance = 0.5;
    const boxOf = (node: ElementLike): LayoutBox => {
      const rect = node.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
      };
    };
    const describe = (node: ElementLike): string => {
      const tag = node.tagName.toLowerCase();
      const classes = String(node.className).trim().split(/\s+/u).filter(Boolean).slice(0, 2).join('.');
      return classes === '' ? tag : `${tag}.${classes}`;
    };
    const horizontalClippers = (node: ElementLike): string[] => {
      const result: string[] = [];
      const nodeBox = boxOf(node);
      let ancestor = node.parentElement;
      while (ancestor !== null && result.length < 4) {
        const style = getComputedStyle(ancestor);
        const ancestorBox = boxOf(ancestor);
        if (
          style.overflowX !== 'visible' &&
          (nodeBox.left < ancestorBox.left - tolerance || nodeBox.right > ancestorBox.right + tolerance)
        ) {
          result.push(`${describe(ancestor)} ${style.overflowX}`);
        }
        ancestor = ancestor.parentElement;
      }
      return result;
    };
    const root = document.querySelector('[data-page="settings"]');
    const field = root?.querySelector(targetSelector) ?? null;
    const input = field?.querySelector('input') ?? null;
    const message = field?.querySelector('p[id$="-message"]') ?? null;
    const undo = [...(field?.querySelectorAll('button') ?? [])].find((button) => {
      const label = (button.textContent ?? '').trim().toLocaleLowerCase('en-US');
      return label.includes('撤销') || label.includes('undo');
    });
    const saveBar = document.querySelector('.dshws-page > div > :last-child:has(> button)');
    const saveButton = saveBar?.querySelector('button') ?? null;
    if (
      root === null ||
      field === null ||
      input === null ||
      message === null ||
      undo === undefined ||
      saveBar === null ||
      saveButton === null
    ) {
      return null;
    }
    const lineHeight = Number.parseFloat(getComputedStyle(message).lineHeight);
    const clipped = [...new Set([field, input, message, undo, saveBar, saveButton].flatMap((node) => horizontalClippers(node)))];
    return {
      viewportWidth: window.innerWidth,
      root: { ...boxOf(root), scrollWidth: root.scrollWidth, clientWidth: root.clientWidth },
      field: boxOf(field),
      input: { ...boxOf(input), valueLength: input.value?.length ?? 0 },
      message: {
        ...boxOf(message),
        scrollWidth: message.scrollWidth,
        clientWidth: message.clientWidth,
        lineHeight: Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 20,
      },
      undo: boxOf(undo),
      saveBar: boxOf(saveBar),
      saveButton: boxOf(saveButton),
      clipped,
    };
  }, fieldSelector);
  if (geometry === null) {
    failures.push('long error geometry could not be measured');
  } else {
    if (geometry.viewportWidth !== 1728) {
      failures.push(`long error viewport expected 1728 actual ${geometry.viewportWidth}`);
    }
    const audit = auditLongErrorGeometry(geometry);
    observations.push({ name: 'long-error-geometry', geometry, audit });
    failures.push(...audit.map((failure) => `long error: ${failure}`));
  }
  await scroll(page, 'bottom');
  await frames(page);
  const saveBar = await inspectOne(page, FOOTER, 'document');
  const saveButton = await inspectOne(page, SAVE_BUTTON, 'document');
  observations.push({ name: 'long-error-save-bar', saveBar: brief(saveBar), saveButton: brief(saveButton) });
  if (
    saveBar === null ||
    saveButton === null ||
    !saveBar.within ||
    !saveButton.within ||
    !saveButton.hitOwn ||
    saveBar.display === 'none' ||
    saveBar.visibility !== 'visible' ||
    saveButton.display === 'none' ||
    saveButton.visibility !== 'visible'
  ) {
    failures.push(`save bar is not visibly contained ${JSON.stringify({ saveBar: brief(saveBar), saveButton: brief(saveButton) })}`);
  }
  if (saveButton === null || saveButton.disabled !== true) {
    failures.push(`invalid long fetchOrder must keep save disabled ${JSON.stringify(brief(saveButton))}`);
  }
  await scroll(page, fieldSelector);
  await frames(page);
  const undoButtons = (await inspect(page, `${fieldSelector} button`)).filter((hit) => isUndoLabel(hit.label));
  const undo = undoButtons[0] ?? null;
  observations.push({ name: 'long-error-undo-control', count: undoButtons.length, undo: brief(undo) });
  if (undoButtons.length !== 1) failures.push(`long error undo count expected 1 actual ${undoButtons.length}`);
  if (undo !== null && !clickable(undo)) {
    failures.push(`long error undo is not visibly reachable ${JSON.stringify(brief(undo))}`);
  }
  const focused = await page.evaluate((targetSelector) => {
    const field = document.querySelector('[data-page="settings"]')?.querySelector(targetSelector) ?? null;
    const button = [...(field?.querySelectorAll('button') ?? [])].find((candidate) => {
      const label = (candidate.textContent ?? '').trim().toLocaleLowerCase('en-US');
      return label.includes('撤销') || label.includes('undo');
    });
    if (button === undefined || button.disabled) return false;
    button.focus({ preventScroll: true });
    return document.activeElement === button;
  }, fieldSelector);
  let restored = false;
  if (!focused) {
    failures.push('long error undo could not be focused for keyboard activation');
  } else {
    await page.keyboard.press('Enter');
    restored = await timed(() =>
      page.waitForFunction(
        ({ targetSelector, initialValue }) => {
          const field = document.querySelector('[data-page="settings"]')?.querySelector(targetSelector) ?? null;
          const input = field?.querySelector('input') ?? null;
          const message = field?.querySelector('p[id$="-message"]') ?? null;
          const save = document.querySelector('.dshws-page > div > :last-child:has(> button) > button');
          const undoCount = [...(field?.querySelectorAll('button') ?? [])].filter((button) => {
            const label = (button.textContent ?? '').trim().toLocaleLowerCase('en-US');
            return label.includes('撤销') || label.includes('undo');
          }).length;
          return (
            input?.value === initialValue &&
            input.getAttribute('aria-invalid') !== 'true' &&
            message === null &&
            undoCount === 0 &&
            save?.disabled === true
          );
        },
        { targetSelector: fieldSelector, initialValue: initial.value },
        { timeout: 5000 },
      ),
    );
  }
  const after = await page.evaluate(
    ({ targetSelector, initialValue }) => {
      const field = document.querySelector('[data-page="settings"]')?.querySelector(targetSelector) ?? null;
      const input = field?.querySelector('input') ?? null;
      const save = document.querySelector('.dshws-page > div > :last-child:has(> button) > button');
      const undoCount = [...(field?.querySelectorAll('button') ?? [])].filter((button) => {
        const label = (button.textContent ?? '').trim().toLocaleLowerCase('en-US');
        return label.includes('撤销') || label.includes('undo');
      }).length;
      return {
        inputMatchesInitial: input?.value === initialValue,
        ariaInvalid: input?.getAttribute('aria-invalid') ?? null,
        messagePresent: field?.querySelector('p[id$="-message"]') !== null,
        undoCount,
        saveDisabled: save?.disabled ?? null,
      };
    },
    { targetSelector: fieldSelector, initialValue: initial.value },
  );
  observations.push({ name: 'long-error-after-undo', focused, restored, ...after });
  if (
    !restored ||
    !after.inputMatchesInitial ||
    after.ariaInvalid !== null ||
    after.messagePresent ||
    after.undoCount !== 0 ||
    after.saveDisabled !== true
  ) {
    failures.push(`long error undo did not restore the initial value ${JSON.stringify({ focused, restored, after })}`);
  }
  return done('long-error-containment', failures, observations);
}

async function readNumericHelpState(page: BehaviorPage, field: string, helpId: string, expectedErrors: readonly NumericDescriptionState[]) {
  return page.evaluate(
    ({ fieldKey, helpControlsId, errorDescriptions }) => {
      const container = document.querySelector('[data-page="settings"]')?.querySelector(`[data-field="${fieldKey}"]`) ?? null;
      const input = container?.querySelector('input') ?? null;
      const help =
        [...(container?.querySelectorAll('button[aria-controls][aria-expanded]') ?? [])].find((node) =>
          (node.getAttribute('aria-controls') ?? '').trim().split(/\s+/u).includes(helpControlsId),
        ) ?? null;
      const region = helpControlsId === '' ? null : document.getElementById(helpControlsId);
      const rect = region?.getBoundingClientRect() ?? null;
      const style = region === null ? null : getComputedStyle(region);
      const center = rect === null ? null : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const hit = center === null ? null : document.elementFromPoint(center.x, center.y);
      const within =
        rect !== null &&
        rect.left >= 0 &&
        rect.top >= 0 &&
        rect.left + rect.width <= window.innerWidth &&
        rect.top + rect.height <= window.innerHeight;
      const hitOwn = region !== null && hit !== null && (hit === region || region.contains(hit));
      const ariaHidden = region !== null && region.closest('[aria-hidden="true"]') !== null;
      const described = (input?.getAttribute('aria-describedby') ?? '').split(/\s+/u).filter(Boolean);
      const descriptions = described.map((name) => {
        const target = document.getElementById(name);
        const targetRect = target?.getBoundingClientRect() ?? null;
        const targetStyle = target === null ? null : getComputedStyle(target);
        return {
          id: name,
          text: (target?.textContent ?? '').trim(),
          visible:
            target !== null &&
            target.closest('[hidden],[inert],[aria-hidden="true"]') === null &&
            targetRect !== null &&
            targetRect.width > 0 &&
            targetRect.height > 0 &&
            targetStyle !== null &&
            targetStyle.display !== 'none' &&
            targetStyle.visibility === 'visible' &&
            Number(targetStyle.opacity) > 0,
        };
      });
      const errorLinked =
        errorDescriptions.length === 1 &&
        errorDescriptions.every((expected) => {
          const actual = descriptions.find((item) => item.id === expected.id);
          return actual !== undefined && actual.visible && actual.text !== '' && actual.text === expected.text;
        });
      const regionVisible =
        region !== null &&
        region.getAttribute('role') === 'region' &&
        region.closest('[hidden],[inert],[aria-hidden="true"]') === null &&
        rect !== null &&
        rect.width > 0 &&
        rect.height > 0 &&
        style !== null &&
        style.display !== 'none' &&
        style.visibility === 'visible' &&
        Number(style.opacity) > 0 &&
        within &&
        hitOwn;
      return {
        helpFound: help !== null,
        expanded: help?.getAttribute('aria-expanded') === 'true',
        ariaInvalid: input?.getAttribute('aria-invalid') ?? null,
        regionFound: region !== null && region.getAttribute('role') === 'region',
        regionNamed: (region?.getAttribute('aria-label') ?? '').trim() !== '',
        regionTextLength: (region?.textContent ?? '').trim().length,
        regionWithin: within,
        regionHitOwn: hitOwn,
        regionOpacity: style?.opacity ?? null,
        regionAriaHidden: ariaHidden,
        regionVisible,
        descriptionLinked: helpControlsId !== '' && described.includes(helpControlsId),
        errorLinked,
      };
    },
    { fieldKey: field, helpControlsId: helpId, errorDescriptions: expectedErrors },
  );
}
export async function checkNumericFieldHelp(page: BehaviorPage, field = 'fastMaxFallbacks'): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  const fieldSelector = `[data-field="${field}"]`;
  if (!(await scroll(page, fieldSelector))) failures.push(`field ${field} could not be scrolled into view`);
  await frames(page);
  const initial = await page.evaluate((fieldKey) => {
    const clean = (value: string | null): string =>
      String(value ?? '')
        .replace(/\s+/gu, ' ')
        .trim();
    const container = document.querySelector('[data-page="settings"]')?.querySelector(`[data-field="${fieldKey}"]`) ?? null;
    const input = container?.querySelector('input') ?? null;
    const inputId = input?.getAttribute('id') ?? '';
    const labels =
      input === null
        ? []
        : [...document.querySelectorAll('label')].filter(
            (label) => (inputId !== '' && label.getAttribute('for') === inputId) || label.contains(input),
          );
    const label = labels[0] ?? null;
    const labelText = clean(label?.textContent ?? '')
      .replace(/[：:]+$/u, '')
      .trim();
    const helpButtons =
      container === null || labelText === ''
        ? []
        : [...container.querySelectorAll('button[aria-label]')].filter((node) =>
            clean(node.getAttribute('aria-label') ?? '').includes(labelText),
          );
    const help = helpButtons[0] ?? null;
    const helpName = clean(help?.getAttribute('aria-label') ?? '');
    const helpControls = (help?.getAttribute('aria-controls') ?? '').trim().split(/\s+/u).filter(Boolean);
    const helpControlsId = helpControls[0] ?? '';
    const described = (input?.getAttribute('aria-describedby') ?? '').split(/\s+/u).filter(Boolean);
    const errorId = inputId === '' ? '' : `${inputId}-message`;
    const errorTarget = errorId === '' ? null : document.getElementById(errorId);
    const descriptionVisible = (target: ElementLike | null): boolean => {
      if (target === null) return false;
      const rect = target.getBoundingClientRect();
      const style = getComputedStyle(target);
      return (
        target.closest('[hidden],[inert],[aria-hidden="true"]') === null &&
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== 'none' &&
        style.visibility === 'visible' &&
        Number(style.opacity) > 0
      );
    };
    const errorDescriptions =
      errorId !== '' && described.includes(errorId)
        ? [
            {
              id: errorId,
              text: (errorTarget?.textContent ?? '').trim(),
              visible: descriptionVisible(errorTarget),
            },
          ]
        : [];
    const labelRect = label?.getBoundingClientRect() ?? null;
    const helpRect = help?.getBoundingClientRect() ?? null;
    const sameRow =
      labelRect !== null &&
      helpRect !== null &&
      Math.min(labelRect.top + labelRect.height, helpRect.top + helpRect.height) - Math.max(labelRect.top, helpRect.top) > 0 &&
      Math.abs(labelRect.top + labelRect.height / 2 - (helpRect.top + helpRect.height / 2)) <=
        Math.max(labelRect.height, helpRect.height) * 0.5;
    return {
      labelCount: labels.length,
      labelTextLength: labelText.length,
      helpCount: helpButtons.length,
      helpNamedForField: helpName !== '' && helpName.includes(labelText),
      sameRow,
      ariaInvalid: input?.getAttribute('aria-invalid') ?? null,
      expanded: help?.getAttribute('aria-expanded') ?? null,
      hasControls: help?.hasAttribute('aria-controls') === true,
      hasExpanded: help?.hasAttribute('aria-expanded') === true,
      helpControlsCount: helpControls.length,
      helpControlsId,
      helpDescribed: helpControlsId !== '' && described.includes(helpControlsId),
      inputId,
      errorId,
      errorDescriptions,
    };
  }, field);
  observations.push({ name: 'numeric-field-help-layout', initial });
  const layoutOk =
    initial.labelCount === 1 &&
    initial.labelTextLength > 0 &&
    initial.helpCount === 1 &&
    initial.helpNamedForField &&
    initial.sameRow &&
    initial.ariaInvalid === 'true' &&
    initial.expanded === 'false' &&
    initial.hasControls &&
    initial.hasExpanded &&
    initial.helpControlsCount === 1 &&
    initial.helpControlsId !== '' &&
    !initial.helpDescribed &&
    initial.inputId !== '' &&
    initial.errorId === `${initial.inputId}-message` &&
    initial.errorId !== initial.helpControlsId &&
    initial.errorDescriptions.length === 1 &&
    initial.errorDescriptions.every((target) => target.id === initial.errorId && target.text !== '' && target.visible);
  if (!layoutOk) {
    failures.push(`numeric field help layout invalid ${JSON.stringify(initial)}`);
    return done('numeric-field-help', failures, observations);
  }
  const escapedHelpId = initial.helpControlsId.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  const helpSelector = `${fieldSelector} button[aria-controls="${escapedHelpId}"]`;
  if (!(await focusSelector(page, helpSelector))) {
    failures.push('field help button is not keyboard-focusable');
    return done('numeric-field-help', failures, observations);
  }
  await page.keyboard.press('Enter');
  const opened = await timed(() =>
    page.waitForFunction(
      (targetSelector) =>
        document.querySelector('[data-page="settings"]')?.querySelector(targetSelector)?.getAttribute('aria-expanded') === 'true',
      helpSelector,
      { timeout: 4000 },
    ),
  );
  if (!opened) {
    failures.push('field help content did not open from keyboard Enter');
    return done('numeric-field-help', failures, observations);
  }
  await frames(page);
  const openState = await readNumericHelpState(page, field, initial.helpControlsId, initial.errorDescriptions);
  observations.push({ name: 'numeric-field-help-open', ...openState });
  const openOk =
    openState.helpFound &&
    openState.expanded &&
    openState.regionFound &&
    openState.regionNamed &&
    openState.regionTextLength > 0 &&
    openState.regionVisible &&
    openState.descriptionLinked &&
    openState.errorLinked &&
    openState.ariaInvalid === initial.ariaInvalid;
  if (!openOk) failures.push(`numeric field help open state invalid ${JSON.stringify(openState)}`);
  await focusSelector(page, helpSelector);
  await page.keyboard.press('Enter');
  const closed = await timed(() =>
    page.waitForFunction(
      (targetSelector) =>
        document.querySelector('[data-page="settings"]')?.querySelector(targetSelector)?.getAttribute('aria-expanded') === 'false',
      helpSelector,
      { timeout: 4000 },
    ),
  );
  if (!closed) {
    failures.push('field help content did not close from keyboard Enter');
    return done('numeric-field-help', failures, observations);
  }
  await frames(page);
  const closedState = await readNumericHelpState(page, field, initial.helpControlsId, initial.errorDescriptions);
  observations.push({ name: 'numeric-field-help-closed', ...closedState });
  if (
    !closedState.helpFound ||
    closedState.expanded ||
    closedState.regionVisible ||
    closedState.descriptionLinked ||
    !closedState.errorLinked ||
    closedState.ariaInvalid !== initial.ariaInvalid
  ) {
    failures.push(`numeric field help closed state invalid ${JSON.stringify(closedState)}`);
  }
  return done('numeric-field-help', failures, observations);
}

export async function checkNonValueHelpTypography(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  const helpSelector = '[data-field="searchMode"] button.dshws-help';
  const helpButtons = await inspect(page, helpSelector);
  observations.push({ name: 'non-value-help-control', count: helpButtons.length, help: brief(helpButtons[0] ?? null) });
  if (helpButtons.length !== 1) failures.push(`non-value field help count expected 1 actual ${helpButtons.length}`);
  if ((await clickSelector(page, helpSelector, 'non-value field help', failures)) === null) {
    return done('non-value-help-typography', failures, observations);
  }
  const opened = await timed(() =>
    page.waitForFunction(
      () =>
        [...document.querySelectorAll('[role="tooltip"]')].some((node) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return (
            node.closest('[hidden],[inert],[aria-hidden="true"]') === null &&
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== 'none' &&
            style.visibility === 'visible' &&
            Number(style.opacity) > 0
          );
        }),
      undefined,
      { timeout: 4000 },
    ),
  );
  await frames(page);
  const pageTypography = await page.evaluate(() => {
    const root = document.querySelector('[data-page="settings"]');
    return { fontFamily: root === null ? null : getComputedStyle(root).fontFamily };
  });
  const visibleTooltips = (await inspect(page, '[role="tooltip"]', 'document')).filter(
    (hit) =>
      hit.hidden === false &&
      hit.inert === false &&
      hit.ariaHidden === false &&
      hit.display !== 'none' &&
      hit.visibility === 'visible' &&
      Number(hit.opacity) > 0 &&
      hit.rect.width > 0 &&
      hit.rect.height > 0,
  );
  const tooltip = visibleTooltips[0];
  observations.push({
    name: 'non-value-help-open',
    opened,
    pageFontFamily: pageTypography.fontFamily,
    visibleCount: visibleTooltips.length,
    tooltip: tooltip === undefined ? null : brief(tooltip),
  });
  if (!opened) failures.push('non-value field help did not expose a visible role=tooltip');
  if (visibleTooltips.length !== 1) failures.push(`visible non-value help tooltip count expected 1 actual ${visibleTooltips.length}`);
  if (tooltip === undefined) {
    failures.push('visible non-value help tooltip is missing');
  } else {
    if (!tooltip.rootContains) failures.push('non-value help tooltip is outside the .dshws-page subtree');
    if (tooltip.fontSize !== '14px') failures.push(`non-value help font-size expected 14px actual ${tooltip.fontSize}`);
    if (tooltip.fontWeight !== '500') failures.push(`non-value help font-weight expected 500 actual ${tooltip.fontWeight}`);
    if (tooltip.lineHeight !== '20px') failures.push(`non-value help line-height expected 20px actual ${tooltip.lineHeight}`);
    if (pageTypography.fontFamily === null || tooltip.fontFamily !== pageTypography.fontFamily) {
      failures.push(`non-value help font-family mismatch page=${String(pageTypography.fontFamily)} tooltip=${tooltip.fontFamily}`);
    }
    if (!tooltip.within) failures.push(`non-value help tooltip is outside the viewport ${JSON.stringify(brief(tooltip))}`);
    if (!tooltip.hitOwn) failures.push(`non-value help tooltip center is occluded ${JSON.stringify(brief(tooltip))}`);
  }
  await page.keyboard.press('Escape');
  await frames(page);
  const closed = await timed(() =>
    page.waitForFunction(
      () =>
        [...document.querySelectorAll('[role="tooltip"]')].every((node) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return (
            node.closest('[hidden],[inert],[aria-hidden="true"]') !== null ||
            rect.width === 0 ||
            rect.height === 0 ||
            style.display === 'none' ||
            style.visibility !== 'visible' ||
            Number(style.opacity) <= 0
          );
        }),
      undefined,
      { timeout: 4000 },
    ),
  );
  const closedTooltips = (await inspect(page, '[role="tooltip"]', 'document')).filter(
    (hit) =>
      hit.hidden === false &&
      hit.inert === false &&
      hit.ariaHidden === false &&
      hit.display !== 'none' &&
      hit.visibility === 'visible' &&
      Number(hit.opacity) > 0 &&
      hit.rect.width > 0 &&
      hit.rect.height > 0,
  );
  observations.push({ name: 'non-value-help-closed', closed, visibleCount: closedTooltips.length });
  if (!closed || closedTooltips.length !== 0) {
    failures.push(`non-value field help did not close from Escape ${JSON.stringify({ closed, visibleCount: closedTooltips.length })}`);
  }
  return done('non-value-help-typography', failures, observations);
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
