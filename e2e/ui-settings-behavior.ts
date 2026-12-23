import type { Page } from 'playwright';

export interface BehaviorPage {
  readonly evaluate: Page['evaluate'];
  readonly waitForFunction: Page['waitForFunction'];
  readonly mouse: Pick<Page['mouse'], 'click'>;
  readonly keyboard: Pick<Page['keyboard'], 'press' | 'type'>;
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

export function cssColorAlpha(color: string | null | undefined): number | null {
  if (color === undefined || color === null) return null;
  const value = color.trim().toLowerCase();
  if (value === '') return null;
  if (value === 'transparent') return 0;
  if (value.startsWith('#')) {
    const hex = value.slice(1);
    if (!/^[0-9a-f]+$/u.test(hex)) return null;
    if (hex.length === 3 || hex.length === 6) return 1;
    if (hex.length === 4 || hex.length === 8) {
      const alpha = Number.parseInt(hex.length === 4 ? (hex[3] ?? '') : hex.slice(6, 8), 16);
      return Number.isNaN(alpha) ? null : alpha / (hex.length === 4 ? 15 : 255);
    }
    return null;
  }
  const body = /^rgba?\(([^()]*)\)$/u.exec(value)?.[1]?.trim();
  if (!body) return null;
  const comma = body.includes(',');
  const parts = body.split(comma ? /\s*,\s*/u : /\s*\/\s*/u);
  const channels = comma ? parts.slice(0, 3) : (parts[0] ?? '').trim().split(/\s+/u);
  const valid = (token: string) => /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?%?$/u.test(token);
  if (parts.length > (comma ? 4 : 2) || channels.length !== 3 || !channels.every(valid)) return null;
  const alphaToken = parts[comma ? 3 : 1];
  if (alphaToken === undefined) return 1;
  if (!valid(alphaToken)) return null;
  const percent = alphaToken.endsWith('%');
  const numeric = Number(percent ? alphaToken.slice(0, -1) : alphaToken);
  if (!Number.isFinite(numeric)) return null;
  return Math.min(1, Math.max(0, percent ? numeric / 100 : numeric));
}

export function isTransparentCssColor(color: string | null | undefined): boolean {
  const alpha = cssColorAlpha(color);
  return alpha !== null && alpha <= 0;
}

export function hasVisibleCssColor(color: string | null | undefined): boolean {
  const alpha = cssColorAlpha(color);
  return alpha !== null && alpha > 0;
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
  readonly backgroundColor: string;
  readonly color: string;
  readonly display: string;
  readonly visibility: string;
  readonly opacity: string;
  readonly fontSize: string;
  readonly fontWeight: string;
  readonly fontFamily: string;
  readonly lineHeight: string;
  readonly overflowX: string;
  readonly overflowY: string;
  readonly transitionDuration: string;
  readonly animationDuration: string;
  readonly borderTopWidth: string;
  readonly borderTopStyle: string;
  readonly borderTopColor: string;
  readonly borderLeftWidth: string;
  readonly borderLeftStyle: string;
  readonly borderLeftColor: string;
  readonly outlineColor: string;
  readonly outlineStyle: string;
  readonly outlineWidth: string;
  readonly textDecorationLine: string;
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
  matchMedia(query: string): { readonly matches: boolean };
}

declare const document: DocumentLike;
declare const window: WindowLike;
declare function getComputedStyle(element: ElementLike, pseudoElement?: string): Style;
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
const ANYSEARCH_SWITCH = '[data-service-row="anysearch"] [role="switch"]';
const ANYSEARCH_FETCH_SWITCH = '[data-field="anysearchFetchEnabled"] [role="switch"]';
const CLEAN_SWITCH = '[data-field="anysearchCleanContent"] [role="switch"]';
const FETCH_POLICY = '[data-card="quick"] [data-fetch-policy]';
const FETCH_TRIGGER = '[data-card="quick"] [data-field="fetchMode"] :is(.dshws-fetch-control, .dshws-field-control) button';
const FOOTER = '.dshws-page > div > :last-child:has(> button)';
const INTENT_ROUTING_SWITCH = '#dsh-reach-advanced-panel-search [data-field="intentRouting"] [role="switch"]';
const LEGACY_CLOUD_FIELD = '[data-field="cloudFetchEnabled"]';
const SAVE_BUTTON = `${FOOTER} > button`;
const NETWORK_TRIGGER = '[data-field="firecrawlNetworkMode"] .dshws-field-control button';

function overlapArea(left: Rect, right: Rect): number {
  const width = Math.min(left.left + left.width, right.left + right.width) - Math.max(left.left, right.left);
  const height = Math.min(left.top + left.height, right.top + right.height) - Math.max(left.top, right.top);
  return width > 0 && height > 0 ? width * height : 0;
}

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

async function waitServiceDetail(page: BehaviorPage, id: string, failures: string[]): Promise<boolean> {
  const visible = await timed(() =>
    page.waitForFunction(
      (serviceId) => {
        const detail = document.querySelector(`[data-service-detail="${serviceId}"]`);
        if (detail === null) return false;
        const rect = detail.getBoundingClientRect();
        const style = getComputedStyle(detail);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          detail.closest('[inert]') === null
        );
      },
      id,
      { timeout: 4000 },
    ),
  );
  if (!visible) failures.push(`service detail ${id} did not become visible`);
  return visible;
}

async function ensureServiceAdvanced(page: BehaviorPage, id: string, failures: string[]): Promise<boolean> {
  const toggle = `[data-service-advanced-toggle="${id}"]`;
  const panel = `[data-service-advanced-panel="${id}"]`;
  const expanded = await page.evaluate((selector) => document.querySelector(selector)?.getAttribute('aria-expanded') === 'true', toggle);
  if (!expanded && (await clickSelector(page, toggle, `service ${id} advanced toggle`, failures)) === null) return false;
  const opened = await timed(() =>
    page.waitForFunction(
      (panelSelector) => {
        const node = document.querySelector(panelSelector);
        if (node === null) return false;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return (
          node.getAttribute('data-open') === 'true' &&
          !node.hasAttribute('inert') &&
          !node.hasAttribute('aria-hidden') &&
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility === 'visible' &&
          node.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running')
        );
      },
      panel,
      { timeout: 5000 },
    ),
  );
  if (!opened) failures.push(`service ${id} advanced did not settle open`);
  return opened;
}

async function collapseServiceAdvanced(
  page: BehaviorPage,
  id: string,
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<void> {
  const toggle = `[data-service-advanced-toggle="${id}"]`;
  const panel = `[data-service-advanced-panel="${id}"]`;
  const expanded = await page.evaluate((selector) => document.querySelector(selector)?.getAttribute('aria-expanded') === 'true', toggle);
  if (expanded) await clickSelector(page, toggle, `service ${id} advanced collapse`, failures);
  const settled = await timed(() =>
    page.waitForFunction(
      (panelSelector) => {
        const node = document.querySelector(panelSelector);
        if (node === null) return false;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return (
          node.getAttribute('data-open') === 'false' &&
          node.hasAttribute('inert') &&
          node.getAttribute('aria-hidden') === 'true' &&
          rect.height === 0 &&
          style.visibility === 'hidden' &&
          node.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running')
        );
      },
      panel,
      { timeout: 5000 },
    ),
  );
  const collapsed = await page.evaluate((panelSelector) => {
    const node = document.querySelector(panelSelector);
    if (node === null) return null;
    const inner = node.querySelector('.dshws-subgroup-inner');
    const visibleMenus = [...document.querySelectorAll('[role="menuitem"]')].filter((menu) => {
      const style = getComputedStyle(menu);
      const rect = menu.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    }).length;
    return {
      open: node.getAttribute('data-open'),
      inert: node.hasAttribute('inert'),
      ariaHidden: node.getAttribute('aria-hidden'),
      height: node.getBoundingClientRect().height,
      visibility: getComputedStyle(node).visibility,
      overflow: inner === null ? null : getComputedStyle(inner).overflowX,
      menus: visibleMenus,
    };
  }, panel);
  observations.push({ name: 'service-advanced-collapsed', service: id, settled, collapsed });
  if (
    !settled ||
    collapsed === null ||
    collapsed.open !== 'false' ||
    !collapsed.inert ||
    collapsed.ariaHidden !== 'true' ||
    collapsed.height !== 0 ||
    collapsed.visibility !== 'hidden' ||
    collapsed.overflow !== 'hidden' ||
    collapsed.menus !== 0
  ) {
    failures.push(`collapsed service advanced container still exposes content: ${JSON.stringify({ id, settled, collapsed })}`);
  }
}

async function exerciseServiceNetworkMenu(
  page: BehaviorPage,
  scope: string,
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<boolean> {
  const trigger = await clickSelector(page, NETWORK_TRIGGER, `${scope} network mode trigger`, failures);
  if (trigger === null) return false;
  const original = trigger.label;
  if (!(await waitMenus(page, 3))) {
    const labels = (await menuItems(page)).map((item) => item.label);
    failures.push(`${scope} network mode menu expected 3 visible options, got ${JSON.stringify(labels)}`);
    await page.keyboard.press('Escape');
    await waitMenus(page, 0);
    return false;
  }
  await frames(page);
  const items = await menuItems(page);
  observations.push({ name: `${scope}-network-menu`, original, labels: items.map((item) => item.label) });
  if (items.length !== 3)
    failures.push(`${scope} network mode menu expected 3 options, got ${JSON.stringify(items.map((item) => item.label))}`);
  const target = items.find((item) => item.label !== original) ?? null;
  if (target === null) {
    failures.push(`${scope} network mode menu has no non-current option after ${JSON.stringify(original)}`);
    await page.keyboard.press('Escape');
    await waitMenus(page, 0);
    return false;
  }
  if (!clickable(target) || target.clippers.length > 0) {
    failures.push(`${scope} network menu option ${JSON.stringify(target.label)} is not usable ${JSON.stringify(brief(target))}`);
    await page.keyboard.press('Escape');
    await waitMenus(page, 0);
    return false;
  }
  await page.mouse.click(target.center.x, target.center.y);
  const closed = await waitMenus(page, 0);
  const selected = await inspectOne(page, NETWORK_TRIGGER);
  observations.push({
    name: `${scope}-network-selected`,
    expected: target.label,
    actual: selected?.label ?? null,
    closed,
  });
  const selectedTarget = closed && selected?.label === target.label;
  if (!selectedTarget) {
    failures.push(
      `${scope} network mode pointer selection failed: expected=${JSON.stringify(target.label)} actual=${JSON.stringify(selected?.label ?? null)} closed=${closed}`,
    );
    if (!closed) {
      await page.keyboard.press('Escape');
      if (!(await waitMenus(page, 0))) return false;
    }
    if (selected?.label === original) return false;
  }
  const reopened = await clickSelector(page, NETWORK_TRIGGER, `${scope} network mode restore trigger`, failures);
  if (reopened === null || !(await waitMenus(page, 3))) {
    failures.push(`${scope} network mode menu did not reopen to restore ${JSON.stringify(original)}`);
    await page.keyboard.press('Escape');
    await waitMenus(page, 0);
    return false;
  }
  await frames(page);
  const restoreItem = (await menuItems(page)).find((item) => item.label === original) ?? null;
  if (restoreItem === null || !clickable(restoreItem) || restoreItem.clippers.length > 0) {
    failures.push(`${scope} network restore option ${JSON.stringify(original)} is not usable ${JSON.stringify(brief(restoreItem))}`);
    await page.keyboard.press('Escape');
    await waitMenus(page, 0);
    return false;
  }
  await page.mouse.click(restoreItem.center.x, restoreItem.center.y);
  const restoreClosed = await waitMenus(page, 0);
  const restored = await inspectOne(page, NETWORK_TRIGGER);
  observations.push({
    name: `${scope}-network-restored`,
    expected: original,
    actual: restored?.label ?? null,
    closed: restoreClosed,
  });
  if (!restoreClosed || restored?.label !== original) {
    failures.push(
      `${scope} network mode restore failed: expected=${JSON.stringify(original)} actual=${JSON.stringify(restored?.label ?? null)} closed=${restoreClosed}`,
    );
    if (!restoreClosed) await page.keyboard.press('Escape');
    return false;
  }
  return selectedTarget;
}

async function checkNarrowOverflow(
  page: BehaviorPage,
  scope: string,
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<void> {
  const geometry = await page.evaluate(() => {
    const root = document.querySelector('[data-page="settings"]');
    if (root === null) return null;
    const html = document.querySelector('html');
    const body = document.querySelector('body');
    let scroller = root.parentElement;
    while (scroller !== null) {
      const style = getComputedStyle(scroller);
      if (['auto', 'scroll'].includes(style.overflowX) || ['auto', 'scroll'].includes(style.overflowY)) break;
      scroller = scroller.parentElement;
    }
    const rect = root.getBoundingClientRect();
    return {
      viewport: window.innerWidth,
      root: {
        left: rect.left,
        right: rect.left + rect.width,
        width: rect.width,
        scrollWidth: root.scrollWidth,
        clientWidth: root.clientWidth,
      },
      bodyScrollWidth: body?.scrollWidth ?? null,
      htmlScrollWidth: html?.scrollWidth ?? null,
      scroller:
        scroller === null
          ? null
          : {
              scrollWidth: scroller.scrollWidth,
              clientWidth: scroller.clientWidth,
              className: String(scroller.className),
            },
    };
  });
  observations.push({ name: `${scope}-narrow-overflow`, ...geometry });
  if (geometry === null) {
    failures.push(`${scope} narrow overflow could not measure the settings root`);
    return;
  }
  if (geometry.viewport !== 390) failures.push(`${scope} narrow viewport expected 390 actual ${geometry.viewport}`);
  if (geometry.root.left < -0.5 || geometry.root.right > geometry.viewport + 0.5) {
    failures.push(`${scope} settings root exceeds narrow viewport: ${JSON.stringify(geometry.root)} viewport=${geometry.viewport}`);
  }
  if (geometry.root.scrollWidth > geometry.root.clientWidth + 1) {
    failures.push(
      `${scope} settings root scrolls horizontally: scrollWidth=${geometry.root.scrollWidth} clientWidth=${geometry.root.clientWidth}`,
    );
  }
  if (geometry.bodyScrollWidth === null || geometry.bodyScrollWidth > geometry.viewport + 0.5) {
    failures.push(
      `${scope} body overflows narrow viewport: bodyScrollWidth=${String(geometry.bodyScrollWidth)} viewport=${geometry.viewport}`,
    );
  }
  if (geometry.htmlScrollWidth === null || geometry.htmlScrollWidth > geometry.viewport + 0.5) {
    failures.push(
      `${scope} document overflows narrow viewport: htmlScrollWidth=${String(geometry.htmlScrollWidth)} viewport=${geometry.viewport}`,
    );
  }
  if (geometry.scroller === null || geometry.scroller.scrollWidth > geometry.scroller.clientWidth + 1) {
    failures.push(`${scope} scroll container overflows narrow viewport: ${JSON.stringify(geometry.scroller)}`);
  }
}

async function replaceInputValue(page: BehaviorPage, selector: string, value: string, failures: string[]): Promise<boolean> {
  if (!(await scroll(page, selector))) {
    failures.push(`input ${selector} could not be scrolled into view`);
    return false;
  }
  if (!(await focusSelector(page, selector))) {
    failures.push(`input ${selector} is not keyboard-focusable`);
    return false;
  }
  await page.keyboard.press('Control+A');
  await page.keyboard.type(value);
  const updated = await timed(() =>
    page.waitForFunction(
      ({ targetSelector, wanted }) => document.querySelector(targetSelector)?.value === wanted,
      { targetSelector: selector, wanted: value },
      { timeout: 2000 },
    ),
  );
  if (!updated) {
    failures.push(`input ${selector} did not accept ${JSON.stringify(value)}`);
    return false;
  }
  return true;
}

async function resetFieldDraft(page: BehaviorPage, field: string, failures: string[]): Promise<boolean> {
  if (!(await scroll(page, `[data-field="${field}"]`))) {
    failures.push(`field ${field} could not be scrolled into view for reset`);
    return false;
  }
  const buttons = await inspect(page, `[data-field="${field}"] button`);
  const reset = buttons.find((hit) => hit.label === '撤销' || hit.label === 'Undo') ?? null;
  if (reset === null) {
    failures.push(`reset control for ${field} is missing`);
    return false;
  }
  if (!(await safeClick(page, reset, `${field} reset`, failures))) return false;
  const cleared = await timed(() =>
    page.waitForFunction(
      (selector) =>
        [...document.querySelectorAll(selector)].every((button) => {
          const label = (button.textContent ?? '').trim();
          return label !== '撤销' && label !== 'Undo';
        }),
      `[data-field="${field}"] button`,
      { timeout: 2000 },
    ),
  );
  if (!cleared) failures.push(`reset control for ${field} did not clear its draft`);
  return cleared;
}

async function fieldInvalid(page: BehaviorPage, field: string): Promise<boolean | null> {
  return page.evaluate((key) => {
    const input = document.querySelector(`[data-field="${key}"] input`);
    return input === null ? null : input.getAttribute('aria-invalid') === 'true';
  }, field);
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
  if (!(await scroll(page, FETCH_TRIGGER))) {
    failures.push('fetch mode trigger could not be scrolled into view');
    return false;
  }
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
  await collapseAdvanced(page, failures, observations);
  const serviceChoice = await clickSelector(page, '[data-service-choice="firecrawl"]', 'Firecrawl service choice', failures);
  if (serviceChoice !== null && (await waitServiceDetail(page, 'firecrawl', failures))) {
    if (await ensureServiceAdvanced(page, 'firecrawl', failures)) {
      await exerciseServiceNetworkMenu(page, 'desktop', failures, observations);
      await collapseServiceAdvanced(page, 'firecrawl', failures, observations);
      if (await ensureServiceAdvanced(page, 'firecrawl', failures)) {
        await page.setViewportSize({ width: 390, height: 844 });
        await frames(page, 2);
        await exerciseServiceNetworkMenu(page, 'narrow-390', failures, observations);
        await checkNarrowOverflow(page, 'narrow-390', failures, observations);
        await collapseServiceAdvanced(page, 'firecrawl', failures, observations);
      }
    }
  }
  return done('fetch-mode-menu-access', failures, observations);
}

export function fetchPolicyTextReadable(text: string): boolean {
  return (
    text.length >= 8 &&
    /(?:已启用|enabled)/iu.test(text) &&
    /(?:公开|public|URL|网址)/iu.test(text) &&
    /(?:服务|service)/iu.test(text) &&
    /(?:抓取|fetch|read)/iu.test(text) &&
    !/cloudFetchEnabled|cloudFetchOn|cloudFetchOff/u.test(text)
  );
}

export async function inspectFetchPolicy(page: BehaviorPage) {
  await scroll(page, FETCH_POLICY);
  return page.evaluate((selector) => {
    const root = document.querySelector('[data-page="settings"]');
    const matches = [...(root?.querySelectorAll(selector) ?? [])];
    const node = matches[0] ?? null;
    const interactiveSelector = 'button, input, select, textarea, a, [role="button"], [role="switch"], [role="tab"], [role="menuitem"]';
    if (node === null) {
      return {
        count: matches.length,
        insideQuick: false,
        visible: false,
        within: false,
        interactive: false,
        text: '',
        display: null,
        visibility: null,
        opacity: null,
      };
    }
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const text = (node.textContent ?? '').trim();
    const insideQuick = node.closest('[data-card="quick"]') !== null;
    const interactive = node.closest(interactiveSelector) !== null || node.querySelectorAll(interactiveSelector).length > 0;
    const hiddenAncestor = node.closest('[hidden], [inert], [aria-hidden="true"]') !== null;
    const visible =
      !hiddenAncestor &&
      style.display !== 'none' &&
      style.visibility === 'visible' &&
      Number(style.opacity) > 0 &&
      rect.width > 0 &&
      rect.height > 0;
    const within =
      rect.left >= -0.5 &&
      rect.top >= -0.5 &&
      rect.left + rect.width <= window.innerWidth + 0.5 &&
      rect.top + rect.height <= window.innerHeight + 0.5;
    return {
      count: matches.length,
      insideQuick,
      visible,
      within,
      interactive,
      text,
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
    };
  }, FETCH_POLICY);
}

export function fetchPolicyReadable(state: Awaited<ReturnType<typeof inspectFetchPolicy>>): boolean {
  return (
    state.count === 1 && state.insideQuick && state.visible && state.within && !state.interactive && fetchPolicyTextReadable(state.text)
  );
}

export async function checkVisibleControlsAndSaveBar(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  const legacy = await page.evaluate(
    (selector) => ({
      fields: document.querySelectorAll(selector).length,
      switches: document.querySelectorAll(`${selector} [role="switch"]`).length,
    }),
    LEGACY_CLOUD_FIELD,
  );
  observations.push({ name: 'legacy-cloud-removed', ...legacy });
  if (legacy.fields !== 0 || legacy.switches !== 0) {
    failures.push(`legacy cloud switch must be absent: fields=${legacy.fields} switches=${legacy.switches}`);
  }
  const policy = await inspectFetchPolicy(page);
  observations.push({ name: 'fetch-policy', ...policy });
  if (!fetchPolicyReadable(policy)) {
    failures.push(`fetch policy explanation is missing or not readable: ${JSON.stringify(policy)}`);
  }
  const anysearchChoice = await clickSelector(page, '[data-service-choice="anysearch"]', 'AnySearch service choice', failures);
  if (anysearchChoice !== null) {
    const present = await timed(() =>
      page.waitForFunction(
        ({ fetchSelector, cleanSelector }) => {
          const root = document.querySelector('[data-page="settings"]');
          return root?.querySelector(fetchSelector) !== null && root?.querySelector(cleanSelector) !== null;
        },
        { fetchSelector: ANYSEARCH_FETCH_SWITCH, cleanSelector: CLEAN_SWITCH },
        { timeout: 4000 },
      ),
    );
    if (!present) failures.push('AnySearch fetch and clean-content switches did not appear');
  }
  if ((await inspectOne(page, ANYSEARCH_FETCH_SWITCH)) === null) failures.push('AnySearch fetch switch is missing');
  if ((await inspectOne(page, CLEAN_SWITCH)) === null) failures.push('AnySearch clean-content switch is missing');
  let rowToggle: { readonly original: string | null; readonly changed: boolean } = { original: null, changed: false };
  let fetchToggle: { readonly original: string | null; readonly changed: boolean } = { original: null, changed: false };
  let bandToggle: { readonly selector: string; readonly original: string | null; readonly changed: boolean } | null = null;
  let advancedWasExpanded = false;
  let advancedAttempted = false;
  try {
    await scroll(page, ANYSEARCH_SWITCH);
    const rowHit = await inspectOne(page, ANYSEARCH_SWITCH);
    rowToggle = await toggleSwitch(page, ANYSEARCH_SWITCH, 'AnySearch service switch', rowHit, failures, observations);
    await scroll(page, ANYSEARCH_FETCH_SWITCH);
    const fetchHit = await inspectOne(page, ANYSEARCH_FETCH_SWITCH);
    fetchToggle = await toggleSwitch(page, ANYSEARCH_FETCH_SWITCH, 'AnySearch fetch switch', fetchHit, failures, observations);
    advancedWasExpanded = await page.evaluate(
      (selector) => document.querySelector('[data-page="settings"]')?.querySelector(selector)?.getAttribute('aria-expanded') === 'true',
      ADVANCED_TOGGLE,
    );
    advancedAttempted = true;
    let advancedReady = advancedWasExpanded;
    if (!advancedReady) advancedReady = await ensureAdvanced(page, failures);
    if (advancedReady) advancedReady = await ensureCard(page, 'search', failures);
    const placement = await page.evaluate(
      ({ quickSelector, advancedSelector }) => ({
        quick: document.querySelectorAll(quickSelector).length,
        advanced: document.querySelectorAll(advancedSelector).length,
      }),
      {
        quickSelector: '[data-card="quick"] [data-field="intentRouting"]',
        advancedSelector: INTENT_ROUTING_SWITCH,
      },
    );
    observations.push({ name: 'intent-routing-placement', ...placement });
    if (placement.quick !== 0 || placement.advanced !== 1) {
      failures.push(`intentRouting must remain in advanced search settings: ${JSON.stringify(placement)}`);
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
      const selected = root.querySelector('[data-service-choice][aria-pressed="true"]');
      return {
        top: container.getBoundingClientRect().top,
        clientHeight: container.clientHeight,
        scrollTop: container.scrollTop,
        maxScrollTop: Math.max(0, container.scrollHeight - container.clientHeight),
        footerHeight: footer.getBoundingClientRect().height,
        selectedService: selected?.getAttribute('data-service-choice') ?? null,
        textLength: (root.textContent ?? '').length,
      };
    }, FOOTER);
    if (geometry === null) {
      failures.push('settings scroll container or savebar footer is missing');
    } else {
      const bandCenter = geometry.top + geometry.clientHeight - geometry.footerHeight / 2;
      const serviceRowIds = await page.evaluate(() =>
        [...document.querySelectorAll('[data-service-row]')]
          .map((row) => row.getAttribute('data-service-row') ?? '')
          .filter((id) => id !== ''),
      );
      const candidateSpecs: readonly { readonly key: string; readonly selector: string }[] = [
        { key: 'anysearchFetchEnabled', selector: ANYSEARCH_FETCH_SWITCH },
        { key: 'anysearchCleanContent', selector: CLEAN_SWITCH },
        { key: 'serviceRow:anysearch', selector: ANYSEARCH_SWITCH },
        ...serviceRowIds
          .filter((id) => id !== 'anysearch')
          .map((id) => ({
            key: `serviceRow:${id}`,
            selector: `[data-service-row="${id.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"] [role="switch"]`,
          })),
        ...(advancedReady ? [{ key: 'intentRouting', selector: INTENT_ROUTING_SWITCH }] : []),
      ];
      const candidates = [];
      for (const { key, selector } of candidateSpecs) {
        const hit = await inspectOne(page, selector);
        const visible =
          hit !== null &&
          !hit.hidden &&
          !hit.inert &&
          !hit.ariaHidden &&
          hit.display !== 'none' &&
          hit.visibility !== 'hidden' &&
          Number(hit.opacity) > 0 &&
          hit.rect.width > 0 &&
          hit.rect.height > 0;
        const scrollTop = visible && hit !== null ? geometry.scrollTop + hit.center.y - bandCenter : 0;
        candidates.push({
          key,
          selector,
          visible,
          reachable: visible && scrollTop >= 0 && scrollTop <= geometry.maxScrollTop,
          scrollTop,
          centerY: hit?.center.y ?? null,
          label: hit?.label ?? null,
          checked: hit?.checked ?? null,
        });
      }
      const chosen = candidates.find((candidate) => candidate.reachable) ?? null;
      observations.push({
        name: 'savebar-band',
        bandCenter,
        initialScrollTop: geometry.scrollTop,
        maxScrollTop: geometry.maxScrollTop,
        selectedService: geometry.selectedService,
        textLength: geometry.textLength,
        chosen,
        candidates,
      });
      if (chosen === null) {
        failures.push(`no anchored switch can naturally reach the historical savebar band ${JSON.stringify(candidates)}`);
      } else {
        await scroll(page, chosen.scrollTop);
        const aligned = await inspectOne(page, chosen.selector);
        const footer = await inspectOne(page, FOOTER, 'document');
        const distance = aligned === null ? null : aligned.center.y - bandCenter;
        const overlap = aligned === null || footer === null ? null : overlapArea(aligned.rect, footer.rect);
        observations.push({
          name: 'savebar-band-target',
          key: chosen.key,
          distance,
          overlap,
          target: brief(aligned),
          footer: brief(footer),
        });
        if (footer === null || footer.rect.width <= 0 || footer.rect.height <= 0) {
          failures.push(`savebar footer is not measurable at the aligned band ${JSON.stringify(brief(footer))}`);
        }
        if (aligned !== null && footer !== null && overlap !== null && overlap > 0) {
          failures.push(
            `savebar footer overlaps ${chosen.key}: target=${JSON.stringify(aligned.rect)} footer=${JSON.stringify(footer.rect)} overlapArea=${overlap}`,
          );
        }
        if (aligned === null || distance === null || Math.abs(distance) > 1.5) {
          failures.push(`savebar band target ${chosen.key} is not aligned: distance=${distance}`);
        } else if (!clickable(aligned)) {
          failures.push(
            `savebar band target ${chosen.key} is not pointer-operable ${JSON.stringify({ target: brief(aligned), footer: brief(footer), distance })}`,
          );
        } else {
          const bandResult = await toggleSwitch(page, chosen.selector, `savebar band ${chosen.key}`, aligned, failures, observations);
          if (bandResult.changed && bandResult.original !== null) {
            bandToggle = { selector: chosen.selector, original: bandResult.original, changed: true };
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
    const needsRestore =
      (rowToggle.changed && rowToggle.original !== null) ||
      (fetchToggle.changed && fetchToggle.original !== null) ||
      (bandToggle !== null && bandToggle.changed && bandToggle.original !== null);
    if (save === null || !save.within || !save.hitOwn || (needsRestore && (!focusable || save.disabled))) {
      failures.push(`save button is not reachable at document end ${JSON.stringify({ save: brief(save), focusable })}`);
    }
  } finally {
    const restoreTracked = async (selector: string, original: string, label: string): Promise<void> => {
      if (!(await scroll(page, selector))) failures.push(`${label} could not be scrolled into view for restore`);
      await restoreSwitch(page, selector, original, label, failures, observations);
    };
    if (bandToggle !== null && bandToggle.original !== null) {
      await restoreTracked(bandToggle.selector, bandToggle.original, 'savebar band switch');
    }
    if (rowToggle.changed && rowToggle.original !== null) {
      await restoreTracked(ANYSEARCH_SWITCH, rowToggle.original, 'AnySearch service switch');
    }
    if (fetchToggle.changed && fetchToggle.original !== null) {
      await restoreTracked(ANYSEARCH_FETCH_SWITCH, fetchToggle.original, 'AnySearch fetch switch');
    }
    if (advancedAttempted && !advancedWasExpanded) await collapseAdvanced(page, failures, observations);
  }
  return done('visible-controls-savebar', failures, observations);
}

async function checkFastPrimaryDraft(
  page: BehaviorPage,
  qualityFields: readonly string[],
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<void> {
  if (!(await selectSearchMode(page, 'fast', failures))) return;
  if (!(await replaceInputValue(page, '[data-field="fastPrimaryProvider"] input', 'keenable', failures))) return;
  if (await selectSearchMode(page, 'auto', failures)) {
    await checkFields(
      page,
      'search-draft-primary-auto',
      { visible: ['fastPrimaryProvider'], hidden: [...qualityFields, 'fastMaxFallbacks'] },
      failures,
      observations,
    );
  }
  if (await selectSearchMode(page, 'quality', failures)) {
    await checkFields(
      page,
      'search-draft-primary-quality',
      { visible: [...qualityFields, 'fastPrimaryProvider'], hidden: ['fastMaxFallbacks'] },
      failures,
      observations,
    );
  }
  if (await resetFieldDraft(page, 'fastPrimaryProvider', failures)) {
    await checkFields(
      page,
      'search-quality-after-primary-reset',
      { visible: qualityFields, hidden: ['fastPrimaryProvider', 'fastMaxFallbacks'] },
      failures,
      observations,
    );
  }
}

async function checkFastFallbackDraft(
  page: BehaviorPage,
  qualityFields: readonly string[],
  fastFields: readonly string[],
  failures: string[],
  observations: Record<string, unknown>[],
): Promise<void> {
  if (!(await selectSearchMode(page, 'fast', failures))) return;
  if (!(await replaceInputValue(page, '[data-field="fastMaxFallbacks"] input', '0', failures))) return;
  await frames(page);
  const zeroInvalid = await fieldInvalid(page, 'fastMaxFallbacks');
  if (zeroInvalid !== false) failures.push(`fastMaxFallbacks 0 should be accepted, aria-invalid=${String(zeroInvalid)}`);
  if (await selectSearchMode(page, 'auto', failures)) {
    await checkFields(
      page,
      'search-draft-fallback-auto',
      { visible: ['fastMaxFallbacks'], hidden: [...qualityFields, 'fastPrimaryProvider'] },
      failures,
      observations,
    );
  }
  if (await selectSearchMode(page, 'quality', failures)) {
    await checkFields(
      page,
      'search-draft-fallback-quality',
      { visible: [...qualityFields, 'fastMaxFallbacks'], hidden: ['fastPrimaryProvider'] },
      failures,
      observations,
    );
  }
  if (!(await selectSearchMode(page, 'fast', failures))) return;
  if (await replaceInputValue(page, '[data-field="fastMaxFallbacks"] input', '5', failures)) {
    await frames(page);
    const fiveInvalid = await fieldInvalid(page, 'fastMaxFallbacks');
    if (fiveInvalid !== false) failures.push(`fastMaxFallbacks 5 should be accepted, aria-invalid=${String(fiveInvalid)}`);
  }
  if (await replaceInputValue(page, '[data-field="fastMaxFallbacks"] input', '6', failures)) {
    const sixInvalid = await timed(() =>
      page.waitForFunction(
        () => document.querySelector('[data-field="fastMaxFallbacks"] input')?.getAttribute('aria-invalid') === 'true',
        undefined,
        { timeout: 2000 },
      ),
    );
    if (!sixInvalid) {
      failures.push(`fastMaxFallbacks 6 should be invalid, aria-invalid=${String(await fieldInvalid(page, 'fastMaxFallbacks'))}`);
    }
  }
  if (await selectSearchMode(page, 'auto', failures)) {
    await checkFields(
      page,
      'search-draft-invalid-fallback-auto',
      { visible: ['fastMaxFallbacks'], hidden: [...qualityFields, 'fastPrimaryProvider'] },
      failures,
      observations,
    );
  }
  if (await resetFieldDraft(page, 'fastMaxFallbacks', failures)) {
    await checkFields(
      page,
      'search-auto-after-fallback-reset',
      { visible: [], hidden: [...qualityFields, ...fastFields] },
      failures,
      observations,
    );
  }
}

export async function checkHiddenFieldConsistency(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  const motion = await page.evaluate(() => {
    const root = document.querySelector('[data-page="settings"]');
    const durations = (node: ElementLike): readonly number[] =>
      [getComputedStyle(node).transitionDuration, getComputedStyle(node).animationDuration].flatMap((value) =>
        value
          .split(',')
          .map((part) => Number.parseFloat(part.trim()))
          .filter((duration) => Number.isFinite(duration)),
      );
    return {
      reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      moving:
        root === null
          ? -1
          : [root, ...root.querySelectorAll('*')].filter((node) => durations(node).some((duration) => duration > 0)).length,
    };
  });
  observations.push({ name: 'reduced-motion', ...motion });
  if (!motion.reduced) failures.push('prefers-reduced-motion reduce is not active during hidden-field checks');
  if (motion.moving !== 0) failures.push(`reduced motion left ${motion.moving} animated elements`);
  if (!(await ensureAdvanced(page, failures))) return done('hidden-field-consistency', failures, observations);
  const originalSearch = await searchMode(page);
  if (originalSearch === null) failures.push('selected search mode is missing');
  const fetchCard = await ensureCard(page, 'fetch', failures);
  const originalFetch = fetchCard ? ((await inspectOne(page, FETCH_TRIGGER))?.label ?? null) : null;
  if (originalFetch === null) failures.push('selected fetch mode is missing');

  const qualityFields = ['officialDocsEnabled', 'newsFreshnessEnabled', 'qualityMaxEngines', 'qualityExcludedProviders'];
  const fastFields = ['fastPrimaryProvider', 'fastMaxFallbacks'];
  const searchStages: readonly { readonly name: string; readonly mode: string; readonly expect: Expectation }[] = [
    { name: 'search-auto-1', mode: 'auto', expect: { visible: [], hidden: [...qualityFields, ...fastFields] } },
    { name: 'search-fast', mode: 'fast', expect: { visible: fastFields, hidden: qualityFields } },
    { name: 'search-quality', mode: 'quality', expect: { visible: qualityFields, hidden: fastFields } },
    { name: 'search-auto-2', mode: 'auto', expect: { visible: [], hidden: [...qualityFields, ...fastFields] } },
  ];
  if (await ensureCard(page, 'search', failures)) {
    for (const stage of searchStages) {
      if (await selectSearchMode(page, stage.mode, failures)) await checkFields(page, stage.name, stage.expect, failures, observations);
    }
    await checkFastPrimaryDraft(page, qualityFields, failures, observations);
    await checkFastFallbackDraft(page, qualityFields, fastFields, failures, observations);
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

export async function checkForcedColorsHost(page: BehaviorPage): Promise<UiBehaviorCheckResult> {
  const failures: string[] = [];
  const observations: Record<string, unknown>[] = [];
  await ready(page);
  const forcedActive = await page.evaluate(() => window.matchMedia('(forced-colors: active)').matches);
  observations.push({ name: 'forced-colors-media', active: forcedActive });
  if (!forcedActive) failures.push('forced-colors media query is not active');
  const baseline = await page.evaluate((serviceSelector) => {
    const root = document.querySelector('[data-page="settings"]');
    if (root === null) return null;
    const primary = root.querySelector('.dshws-primary');
    const workspace = root.querySelector('.dshws-workspace');
    const detail = root.querySelector('[data-service-detail]');
    const selectedTab = root.querySelector('[data-field="searchMode"] [role="tab"][aria-selected="true"]');
    const selectedService = root.querySelector('.dshws-service-row-selected .dshws-service-select');
    const selectedServiceName = root.querySelector('.dshws-service-row-selected .dshws-service-name');
    const anysearchSwitch = root.querySelector(serviceSelector);
    const anysearchThumb = anysearchSwitch?.querySelector('span') ?? null;
    const read = (node: ElementLike | null, pseudo?: string) => {
      if (node === null) return null;
      const style = getComputedStyle(node, pseudo);
      return {
        backgroundColor: style.backgroundColor,
        color: style.color,
        borderTopWidth: style.borderTopWidth,
        borderTopStyle: style.borderTopStyle,
        borderTopColor: style.borderTopColor,
        borderLeftWidth: style.borderLeftWidth,
        borderLeftStyle: style.borderLeftStyle,
        borderLeftColor: style.borderLeftColor,
        outlineColor: style.outlineColor,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        textDecorationLine: style.textDecorationLine,
      };
    };
    return {
      primary: read(primary),
      workspace: read(workspace),
      detail: read(detail),
      selectedTab: read(selectedTab),
      selectedTabAfter: read(selectedTab, '::after'),
      selectedService: read(selectedService),
      selectedServiceBefore: read(selectedService, '::before'),
      selectedServiceName: read(selectedServiceName),
      anysearchSwitch: read(anysearchSwitch),
      anysearchThumb: read(anysearchThumb),
      anysearchChecked: anysearchSwitch?.getAttribute('aria-checked') ?? null,
    };
  }, ANYSEARCH_SWITCH);
  observations.push({ name: 'forced-colors-baseline', ...baseline });
  if (baseline === null) {
    failures.push('settings root is missing under forced colors');
    return done('forced-colors-accessibility', failures, observations);
  }
  const primaryBorder = baseline.primary;
  if (primaryBorder === null || primaryBorder.borderTopStyle !== 'solid' || !(Number.parseFloat(primaryBorder.borderTopWidth) > 0)) {
    failures.push(`primary surface border is missing under forced colors: ${JSON.stringify(primaryBorder)}`);
  }
  const canvasText = primaryBorder?.borderTopColor ?? null;
  const workspaceBorder = baseline.workspace;
  if (
    workspaceBorder === null ||
    workspaceBorder.borderTopStyle !== 'solid' ||
    !(Number.parseFloat(workspaceBorder.borderTopWidth) > 0) ||
    workspaceBorder.borderTopColor !== canvasText
  ) {
    failures.push(
      `workspace border does not resolve to CanvasText under forced colors: ${JSON.stringify({ canvasText, workspaceBorder })}`,
    );
  }
  const detailBorder = baseline.detail;
  if (
    detailBorder === null ||
    detailBorder.borderLeftStyle !== 'solid' ||
    !(Number.parseFloat(detailBorder.borderLeftWidth) > 0) ||
    detailBorder.borderLeftColor !== canvasText
  ) {
    failures.push(`detail border does not resolve to CanvasText under forced colors: ${JSON.stringify({ canvasText, detailBorder })}`);
  }
  const highlight = baseline.selectedTabAfter?.backgroundColor ?? null;
  if (!hasVisibleCssColor(highlight)) {
    failures.push(`selected search tab marker is transparent under forced colors: ${JSON.stringify(baseline.selectedTabAfter)}`);
  }
  if (!(baseline.selectedTab?.textDecorationLine ?? '').includes('underline')) {
    failures.push(`selected search tab is not underlined under forced colors: ${JSON.stringify(baseline.selectedTab)}`);
  }
  const selectedServiceBackground = baseline.selectedService?.backgroundColor ?? null;
  if (!isTransparentCssColor(selectedServiceBackground)) {
    failures.push(`selected service background is not transparent under forced colors: ${JSON.stringify(baseline.selectedService)}`);
  }
  const selectedServiceMarker = baseline.selectedServiceBefore?.backgroundColor ?? null;
  if (!hasVisibleCssColor(selectedServiceMarker) || selectedServiceMarker !== highlight) {
    failures.push(
      `selected service marker does not resolve to Highlight under forced colors: ${JSON.stringify({ highlight, selectedServiceMarker })}`,
    );
  }
  const selectedServiceName = baseline.selectedServiceName;
  if (
    selectedServiceName === null ||
    selectedServiceName.color !== canvasText ||
    !selectedServiceName.textDecorationLine.includes('underline')
  ) {
    failures.push(
      `selected service name lacks CanvasText underline under forced colors: ${JSON.stringify({ canvasText, selectedServiceName })}`,
    );
  }
  const anysearchSwitch = baseline.anysearchSwitch;
  if (
    anysearchSwitch === null ||
    anysearchSwitch.borderTopStyle !== 'solid' ||
    !(Number.parseFloat(anysearchSwitch.borderTopWidth) > 0) ||
    anysearchSwitch.borderTopColor !== canvasText
  ) {
    failures.push(
      `AnySearch switch border does not resolve to CanvasText under forced colors: ${JSON.stringify({ canvasText, anysearchSwitch })}`,
    );
  }
  if (!hasVisibleCssColor(baseline.anysearchThumb?.backgroundColor)) {
    failures.push(`AnySearch switch thumb is not visible under forced colors: ${JSON.stringify(baseline.anysearchThumb)}`);
  }
  if (baseline.anysearchChecked !== 'true' && baseline.anysearchChecked !== 'false') {
    failures.push(`AnySearch switch state is invalid under forced colors: ${JSON.stringify(baseline.anysearchChecked)}`);
  }
  if (await ensureAdvanced(page, failures)) {
    const advanced = await page.evaluate(() => {
      const node = document.querySelector('[data-page="settings"]')?.querySelector('.dshws-global-advanced-inner') ?? null;
      if (node === null) return null;
      const style = getComputedStyle(node);
      return {
        borderTopWidth: style.borderTopWidth,
        borderTopStyle: style.borderTopStyle,
        borderTopColor: style.borderTopColor,
      };
    });
    observations.push({ name: 'forced-colors-advanced-border', advanced });
    if (
      advanced === null ||
      advanced.borderTopStyle !== 'solid' ||
      !(Number.parseFloat(advanced.borderTopWidth) > 0) ||
      advanced.borderTopColor !== canvasText
    ) {
      failures.push(
        `global advanced border does not resolve to CanvasText under forced colors: ${JSON.stringify({ canvasText, advanced })}`,
      );
    }
  }
  const focusSelectorText = '.dshws-global-advanced-toggle';
  if (!(await focusSelector(page, focusSelectorText))) {
    failures.push('forced-colors focus target is not keyboard-focusable');
  } else {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const focused = await page.evaluate((selector) => {
      const target = document.querySelector('[data-page="settings"]')?.querySelector(selector) ?? null;
      const active = document.activeElement;
      if (target === null || active === null || active !== target) {
        return { active: active === null ? null : active.tagName, outlineStyle: null, outlineWidth: null, outlineColor: null };
      }
      const style = getComputedStyle(active);
      return {
        active: active.tagName,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
      };
    }, focusSelectorText);
    observations.push({ name: 'forced-colors-focus', ...focused });
    if (focused.outlineStyle !== 'solid' || !(Number.parseFloat(focused.outlineWidth ?? '0') > 0) || focused.outlineColor !== highlight) {
      failures.push(`focus ring does not resolve to Highlight under forced colors: ${JSON.stringify({ highlight, focused })}`);
    }
  }
  const anysearch = await inspectOne(page, ANYSEARCH_SWITCH);
  let anysearchToggled = false;
  if (anysearch === null) {
    failures.push('AnySearch service switch is missing under forced colors');
  } else if (anysearch.checked !== 'true') {
    if ((await clickSelector(page, ANYSEARCH_SWITCH, 'forced-colors AnySearch service switch', failures)) !== null) {
      if (!(await waitChecked(page, ANYSEARCH_SWITCH, 'true'))) {
        failures.push('AnySearch service switch did not become checked under forced colors');
      } else {
        anysearchToggled = true;
      }
    }
  }
  const checkedSwitch = await page.evaluate((selector) => {
    const root = document.querySelector('[data-page="settings"]');
    const node = root?.querySelector(selector) ?? null;
    const thumb = node?.querySelector('span') ?? null;
    const style = node === null ? null : getComputedStyle(node);
    const thumbStyle = thumb === null ? null : getComputedStyle(thumb);
    return {
      checked: node?.getAttribute('aria-checked') ?? null,
      background: style?.backgroundColor ?? null,
      thumbBackground: thumbStyle?.backgroundColor ?? null,
    };
  }, ANYSEARCH_SWITCH);
  observations.push({ name: 'forced-colors-checked-switch', ...checkedSwitch });
  if (checkedSwitch.checked !== 'true' || checkedSwitch.background !== highlight || !hasVisibleCssColor(checkedSwitch.thumbBackground)) {
    failures.push(
      `checked switch does not use Highlight/HighlightText under forced colors: ${JSON.stringify({ highlight, checkedSwitch })}`,
    );
  }
  if (anysearchToggled && baseline.anysearchChecked === 'false') {
    if (!(await scroll(page, ANYSEARCH_SWITCH))) {
      failures.push('AnySearch service switch could not be scrolled into view for forced-colors restore');
    }
    const restored = await clickSelector(page, ANYSEARCH_SWITCH, 'forced-colors AnySearch service restore', failures);
    if (restored === null || !(await waitChecked(page, ANYSEARCH_SWITCH, 'false'))) {
      failures.push('AnySearch service switch did not restore under forced colors');
    }
  }
  return done('forced-colors-accessibility', failures, observations);
}
