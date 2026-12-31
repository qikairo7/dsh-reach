import * as React from 'react';
import { createSettingsPage } from './page.ts';
import { en, zh } from './locale.ts';
import { SETTINGS_STYLE } from './style.ts';
import { createReachPrimitives } from './primitives.ts';
import { createAnnotationView } from './annotation.ts';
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
    useRef: <Value>(initial: Value) => React.useRef<Value>(initial),
  };
  const UI = createReachPrimitives(uiReact);
  const SettingsPage = createSettingsPage({ React: uiReact, h, UI });
  const t = ctx.locale.bind(NS);
  const Page = (props: Record<string, unknown>) => h(SettingsPage, { ...props, t, ctx });

  const Annotation = createAnnotationView(uiReact, t);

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
