import { applyKeyPlan, splitKeyInput } from './draft.ts';
import { BACKENDS, CARDS, PRESETS, PROVIDER_IDS, SETTINGS_UI } from './catalog.ts';
import { createSettingsPage } from './page.ts';
import { en, zh } from './locale.ts';
import { SETTINGS_STYLE } from './style.ts';
import { humanizeVerifyError } from './probe.ts';
import type { PluginCtx } from './host.ts';

(() => {
  window.__ModuleLoader__.load({
    id: '@qikairo7/dsh-reach',
    splitKeyInput,
    applyKeyPlan,
    humanizeVerifyError,
    SETTINGS_UI,
    PRESETS,
    BACKENDS,
    PROVIDER_IDS,
    CARDS,
    factory(require) {
      const React = require('react');
      const UI = require('@deepseek-ai/dsh-client-ui-primitives');
      const h = React.createElement;
      const NS = 'dshWebSearchSettings';
      const PACKAGE = '@qikairo7/dsh-reach';
      const SettingsPage = createSettingsPage({ React, h, UI });
      return {
        inject: ['slots', 'locale', 'remote', 'remote.credentials', 'configForms'],
        apply(ctx: PluginCtx) {
          ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-reach: settings locale');
          const t = ctx.locale.bind(NS);
          const Page = (props: Record<string, unknown>) => h(SettingsPage, { ...props, t, ctx });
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
          ctx.effect(() => {
            const root: Document | undefined = globalThis.document;
            if (root === undefined) return () => {};
            const el = root.createElement('style');
            el.textContent = SETTINGS_STYLE;
            root.head.appendChild(el);
            return () => el.remove();
          }, 'dsh-reach: settings style');
        },
      };
    },
  });
})();
