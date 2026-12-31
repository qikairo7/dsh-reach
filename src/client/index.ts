import * as React from 'react';
import { createSettingsPage } from './page.ts';
import { en, zh } from './locale.ts';
import { SETTINGS_STYLE } from './style.ts';
import { createReachPrimitives, formatCallAnnotation } from './primitives.ts';
import { CALL_ANNOTATION_PATH, type CallAnnotation, type CallAnnotationSlotProps } from '../callAnnotationTypes.ts';
import type { PluginCtx } from './host.ts';

export const name = 'dsh-reach-client';
export const inject = ['slots', 'locale', 'remote', 'remote.credentials', 'configForms'];

const NS = 'dshWebSearchSettings';
const PACKAGE = '@qikairo7/dsh-reach';

export function apply(ctx: PluginCtx): void {
  const h = React.createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
  const uiReact = {
    createElement: React.createElement,
    useState: <Value>(initial: Value | (() => Value)) => React.useState(initial),
    useCallback: <Callback>(callback: Callback, dependencies?: unknown[]) =>
      React.useCallback(callback as () => unknown, dependencies as unknown[]) as unknown as Callback,
    useEffect: (effect: () => unknown, dependencies?: unknown[]) => {
      const run = () => {
        const cleanup = effect();
        return typeof cleanup === 'function' ? (cleanup as () => void) : undefined;
      };
      if (dependencies === undefined) React.useEffect(run);
      else React.useEffect(run, dependencies);
    },
  };
  const UI = createReachPrimitives(uiReact);
  const SettingsPage = createSettingsPage({ React: uiReact, h, UI });
  const t = ctx.locale.bind(NS);
  const Page = (props: Record<string, unknown>) => h(SettingsPage, { ...props, t, ctx });

  const validAnnotation = (value: unknown): CallAnnotation | null => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const c = value as Record<string, unknown>;
    if (c.version !== 1 || (c.capability !== 'search' && c.capability !== 'fetch')) return null;
    if (c.outcome !== 'succeeded' && c.outcome !== 'empty' && c.outcome !== 'failed') return null;
    if (typeof c.cached !== 'boolean' || typeof c.fallbacks !== 'number') return null;
    if (!Array.isArray(c.providers) || !c.providers.every((p) => typeof p === 'string')) return null;
    for (const k of ['searches', 'fetches', 'sources', 'statusCode']) {
      const n = c[k];
      if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n))) return null;
    }
    return c.blocked === undefined || typeof c.blocked === 'boolean' ? (c as unknown as CallAnnotation) : null;
  };

  const requestAnnotation = async (callId: string, signal: AbortSignal): Promise<CallAnnotation | null> => {
    try {
      const response = await fetch(CALL_ANNOTATION_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ callId }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as { annotation?: unknown } | null;
      return validAnnotation(payload?.annotation);
    } catch {
      return null;
    }
  };

  const Annotation = (props: Record<string, unknown>) => {
    const owner = (props.callId ? props : (props.owner as CallAnnotationSlotProps | undefined)) as CallAnnotationSlotProps | undefined;
    const callId = typeof owner?.callId === 'string' ? owner.callId : '';
    const toolName = typeof owner?.toolName === 'string' ? owner.toolName : '';
    const isTrackedTool = toolName === 'web_search' || toolName === 'web_fetch' || toolName === 'run_code';
    const [text, setText] = React.useState<string>('');
    React.useEffect(() => {
      let active = true;
      setText('');
      if (callId === '' || !isTrackedTool) {
        return undefined;
      }
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      const applyResult = (annotation: CallAnnotation | null) => {
        if (!active || stopped || annotation === null) return;
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
        const zhMode = document.documentElement.lang.startsWith('zh');
        const nextText = formatCallAnnotation(annotation, zhMode);
        setText(nextText);
      };
      const delays = [0, 400, 1000, 2000, 3000, 4000, 5000];
      const schedule = (index: number) => {
        if (!active || stopped || index >= delays.length) return;
        timer = setTimeout(() => {
          if (!active || stopped) return;
          void requestAnnotation(callId, controller.signal).then((annotation) => {
            applyResult(annotation);
            schedule(index + 1);
          });
        }, delays[index]);
      };
      schedule(0);
      return () => {
        active = false;
        stopped = true;
        controller.abort();
        if (timer !== undefined) clearTimeout(timer);
      };
    }, [callId, toolName]);
    if (text === '') return null;
    return h('span', { className: 'dshws-call-annotation', 'data-reach-annotation': true }, text);
  };

  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-reach: settings locale');
  ctx.effect(
    () =>
      ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register(
          {
            name: 'plugins.bundle.config',
            key: PACKAGE,
            locale: NS,
          },
          Page,
        ),
      ),
    'dsh-reach: bundle settings page',
  );
  ctx.effect(
    () =>
      ctx.slots.inject('tool.call.annotation', () =>
        ctx.slots.register(
          {
            name: 'tool.call.annotation',
            id: 'dsh-reach-call-annotation',
            order: 100,
          },
          Annotation,
        ),
      ),
    'dsh-reach: tool call annotation',
  );
  ctx.effect(() => {
    const root: Document | undefined = globalThis.document;
    if (root === undefined) return () => {};
    const el = root.createElement('style');
    el.textContent = SETTINGS_STYLE;
    root.head.appendChild(el);
    return () => el.remove();
  }, 'dsh-reach: settings style');
}
