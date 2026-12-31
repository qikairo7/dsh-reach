import { CARDS, SETTINGS_UI } from './catalog.ts';
import type { SettingsRow } from './catalog.ts';
import type { Draft } from './draft.ts';
import type { HostPrimitives, HostReact, LocaleText, RenderNode } from './host.ts';
import { groupTitleKey } from './locale.ts';
import { QUICK_FIELDS } from './page-model.ts';
import type { SetState } from './page-types.ts';

type AdvancedRendererInput = {
  h: HostReact['createElement'];
  UI: HostPrimitives;
  t: LocaleText;
  draft: Draft;
  disabled: boolean;
  advancedOpen: Record<string, boolean>;
  setAdvancedOpen: SetState<Record<string, boolean>>;
  advancedTab: string;
  setAdvancedTab: SetState<string>;
  fieldNode: (row: SettingsRow, stripPrefix?: string) => RenderNode;
};

export function createAdvancedSettings({
  h,
  UI,
  t,
  draft,
  disabled,
  advancedOpen,
  setAdvancedOpen,
  advancedTab,
  setAdvancedTab,
  fieldNode,
}: AdvancedRendererInput) {
  return () => {
    const open = advancedOpen.global === true;
    const tabs = CARDS.filter((card) => card.id !== 'backends');
    const active = tabs.find((card) => card.id === advancedTab) ?? tabs[0];
    if (!active) throw new Error('Missing advanced settings tab');
    const parameters = SETTINGS_UI.filter(
      (row) => row.card === active.id && row.group === null && row.level === 'common' && !QUICK_FIELDS.has(row.key),
    );
    const groups = [
      ...new Set(
        SETTINGS_UI.flatMap((row) =>
          row.card === active.id && row.group !== null && !row.group.startsWith('backend:') ? [row.group] : [],
        ),
      ),
    ];
    const errorTabs = tabs.filter(
      (card) => card.id !== active.id && SETTINGS_UI.some((row) => row.card === card.id && draft.field(row.key).invalid),
    );
    return h(
      'section',
      { key: 'advanced-settings', className: 'dshws-advanced' },
      h(
        'button',
        {
          type: 'button',
          className: 'dshws-global-advanced-toggle',
          'aria-expanded': open,
          'aria-controls': 'dsh-reach-advanced',
          onClick: () => setAdvancedOpen((current) => ({ ...current, global: current.global !== true })),
        },
        h('span', {}, t('globalAdvanced')),
        h(UI.IconChevronDownOutlineRegular, { size: 14, className: 'dshws-chevron' }),
      ),
      h(
        'div',
        {
          id: 'dsh-reach-advanced',
          className: 'dshws-global-advanced-body',
          'data-open': open ? 'true' : 'false',
          'aria-hidden': open ? undefined : true,
          inert: open ? undefined : true,
        },
        h(
          'div',
          { className: 'dshws-global-advanced-inner' },
          h(
            'div',
            { className: 'dshws-advanced-tabs', 'data-advanced-tabs': 'true' },
            h(UI.SegmentedControl, {
              id: 'dsh-reach-advanced-tab',
              value: active.id,
              options: tabs.map((card) => ({ value: card.id, label: t(card.titleKey) })),
              onChange: (value) => setAdvancedTab(String(value)),
              label: t('globalAdvanced'),
              controls: 'dsh-reach-advanced-panel',
              disabled,
            }),
          ),
          ...errorTabs.map((card) =>
            h(
              UI.Button,
              {
                key: card.id,
                variant: 'ghost',
                size: 'sm',
                className: 'dshws-advanced-error-link',
                onClick: () => setAdvancedTab(card.id),
              },
              t('errorInTab', { name: t(card.titleKey) }),
            ),
          ),
          h(
            'div',
            {
              id: `dsh-reach-advanced-panel-${active.id}`,
              className: 'dshws-advanced-panel',
              'data-card': active.id,
              role: 'tabpanel',
              'aria-labelledby': `dsh-reach-advanced-tab-${active.id}`,
              tabIndex: -1,
            },
            ...parameters.map((row) => fieldNode(row)),
            ...groups.map((group) =>
              h(
                'section',
                { key: group, className: 'dshws-advanced-group', 'data-group': group },
                h('h3', { className: 'dshws-advanced-group-title' }, t(groupTitleKey(group))),
                ...SETTINGS_UI.filter((row) => row.card === active.id && row.group === group).map((row) => fieldNode(row)),
              ),
            ),
          ),
        ),
      ),
    );
  };
}
