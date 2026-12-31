import { rowOf } from './catalog.ts';
import type { SettingsRow } from './catalog.ts';
import type { Draft, DraftField } from './draft.ts';
import type { HostPrimitives, HostReact, LocaleText, RenderNode } from './host.ts';
import { failureClassKey, fieldHintKey, fieldLabelKey, optionLabelKey } from './locale.ts';

type FieldRendererInput = {
  h: HostReact['createElement'];
  UI: HostPrimitives;
  t: LocaleText;
  draft: Draft;
  disabled: boolean;
};

const SWITCH_CONSTRAINT_KEYS = new Set(['fxEmbedEnabled', 'xSessionEnabled']);

export function createFieldRenderers({ h, UI, t, draft, disabled }: FieldRendererInput) {
  const visible = (row: SettingsRow) => {
    if (draft.field(row.key).draft) return true;
    const quality = draft.field('searchMode').value === 'quality';
    const clean = draft.field('fetchMode').value === 'clean';
    if (row.key === 'cleanExtractProviders' || row.key === 'cleanFetchOrder') return clean;
    if (row.key === 'fetchOrder') return !clean;
    if (row.key === 'officialDocsEnabled' || row.key === 'newsFreshnessEnabled' || row.key.startsWith('enrich')) return quality;
    if (row.group === 'quality') return row.key.startsWith('fast') ? draft.field('searchMode').value === 'fast' : quality;
    return true;
  };

  const fieldProps = (row: SettingsRow) => ({ key: row.key, 'data-field': row.key, hidden: !visible(row) });

  const inlineHint = (row: SettingsRow) => {
    if (row.control === 'switch') return SWITCH_CONSTRAINT_KEYS.has(row.key) ? t(fieldHintKey(row.key)) : undefined;
    if (row.control === 'menu') return undefined;
    return t(fieldHintKey(row.key));
  };

  const labelOf = (row: SettingsRow, stripPrefix = '') => {
    const raw = t(fieldLabelKey(row.key));
    if (stripPrefix === '' || !raw.startsWith(stripPrefix)) return raw;
    return raw.slice(stripPrefix.length).replace(/^[ :：]+/u, '');
  };

  const titleRow = (row: SettingsRow, asLabel = false, stripPrefix = '') =>
    h(
      asLabel ? 'label' : 'span',
      { className: 'dshws-field-label', ...(asLabel ? { htmlFor: `dsh-reach-${row.key}` } : {}) },
      labelOf(row, stripPrefix),
    );

  const invalidTextOf = (row: SettingsRow, state: DraftField) => {
    if (row.kind === 'order') return t('orderInvalid', { ids: state.unknown.join(', ') });
    if (state.invalidReason === 'credential-ref') return t('credentialReferenceInvalid');
    if (state.invalidReason === 'integer') return t('numberIntegerInvalid');
    if (row.min !== undefined && row.max !== undefined) return t('numberRangeInvalid', { min: row.min, max: row.max });
    return t('numberInvalid');
  };

  const fieldShell = (row: SettingsRow, control: RenderNode, note?: RenderNode, stripPrefix = '') =>
    h(
      'div',
      { ...fieldProps(row), className: 'dshws-field-row' },
      h(
        'div',
        { className: 'dshws-field-copy' },
        titleRow(row, false, stripPrefix),
        note !== undefined ? note : inlineHint(row) ? h('p', { className: 'dshws-field-note' }, inlineHint(row)) : null,
      ),
      h('div', { className: 'dshws-field-control' }, control),
    );

  const valueField = (row: SettingsRow, stripPrefix = '') => {
    const label = labelOf(row, stripPrefix);
    return h(
      'div',
      { ...fieldProps(row), className: 'dshws-value-field' },
      h(UI.SettingsValueField, {
        id: `dsh-reach-${row.key}`,
        label,
        hint: inlineHint(row),
        text: String(draft.field(row.key).value ?? ''),
        overridden: draft.field(row.key).draft,
        overriddenLabel: t('unsaved'),
        resetLabel: t('undo'),
        invalid: draft.field(row.key).invalid,
        invalidLabel: invalidTextOf(row, draft.field(row.key)),
        numeric: row.kind === 'number',
        disabled,
        onEdit: (text) => draft.edit(row.key, text),
        onReset: () => draft.undo(row.key),
      }),
    );
  };

  const menuControl = (row: SettingsRow) => {
    const state = draft.field(row.key);
    return h(UI.ChoiceGroup, {
      value: String(state.value ?? ''),
      options: (row.options ?? []).map((option) => ({ value: option, label: t(optionLabelKey(option)) })),
      onChange: (value: string) => draft.edit(row.key, value),
      label: t(fieldLabelKey(row.key)),
      disabled,
    });
  };

  const switchField = (row: SettingsRow, stripPrefix = '') => {
    const state = draft.field(row.key);
    return fieldShell(
      row,
      h(UI.Switch, {
        checked: state.value === true,
        showLabel: false,
        label: t(fieldLabelKey(row.key)),
        disabled,
        onChange: (next) => draft.edit(row.key, next),
      }),
      undefined,
      stripPrefix,
    );
  };

  const checkGroupField = (row: SettingsRow, stripPrefix = '') => {
    const state = draft.field(row.key);
    const selected = new Set(Array.isArray(state.value) ? state.value : []);
    const options = row.options ?? [];
    return h(
      'div',
      { ...fieldProps(row), className: 'dshws-field-stack' },
      titleRow(row, false, stripPrefix),
      h(
        'div',
        { className: 'dshws-checks' },
        ...options.map((option) =>
          h(UI.Checkbox, {
            key: option,
            checked: selected.has(option),
            label: t(failureClassKey(option)),
            disabled,
            onChange: (next) => {
              const wanted = new Set(selected);
              if (next) wanted.add(option);
              else wanted.delete(option);
              draft.edit(
                row.key,
                options.filter((item) => wanted.has(item)),
              );
            },
          }),
        ),
      ),
    );
  };

  const fieldNode = (row: SettingsRow, stripPrefix = '') => {
    if (row.control === 'switch') return switchField(row, stripPrefix);
    if (row.control === 'menu') return fieldShell(row, menuControl(row), undefined, stripPrefix);
    if (row.control === 'checkgroup') return checkGroupField(row, stripPrefix);
    return valueField(row, stripPrefix);
  };

  const primarySettings = () => {
    const fetchMode = rowOf('fetchMode');
    const mode = String(draft.field('searchMode').value ?? 'auto');
    const options = ['auto', 'fast', 'quality'].map((id) => ({ value: id, label: t(optionLabelKey(id)) }));
    const modeControl = h(UI.SegmentedControl, {
      id: 'dsh-reach-search-mode',
      value: mode,
      options,
      onChange: (value) => draft.edit('searchMode', String(value)),
      label: t(fieldLabelKey('searchMode')),
      disabled,
    });
    return h(
      'section',
      { key: 'primary-settings', className: 'dshws-primary', 'data-card': 'quick', 'aria-label': t('quickTitle') },
      h(
        'div',
        { className: 'dshws-primary-field dshws-mode-field', ...fieldProps(rowOf('searchMode')) },
        h(
          'div',
          { className: 'dshws-primary-copy' },
          titleRow(rowOf('searchMode')),
          h('p', { className: 'dshws-primary-note' }, t(`mode${mode.charAt(0).toUpperCase()}${mode.slice(1)}Note`)),
        ),
        h('div', { className: 'dshws-primary-mode' }, modeControl),
      ),
      h(
        'div',
        { className: 'dshws-primary-field dshws-fetch-field', ...fieldProps(fetchMode) },
        h(
          'div',
          { className: 'dshws-primary-copy' },
          titleRow(fetchMode),
          h('p', { className: 'dshws-primary-note', 'data-fetch-policy': 'true' }, t('fetchPolicy')),
        ),
        h('div', { className: 'dshws-fetch-control' }, menuControl(fetchMode)),
      ),
    );
  };

  return { fieldNode, primarySettings };
}
