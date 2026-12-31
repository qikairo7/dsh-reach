import { rowOf } from './catalog.ts';
import type { SettingsRow } from './catalog.ts';
import type { Draft, DraftField } from './draft.ts';
import type { HostPrimitives, HostReact, LocaleText, RenderNode } from './host.ts';
import { failureClassKey, fieldHintKey, fieldLabelKey, optionLabelKey } from './locale.ts';
const PRIMARY_PROVIDER_OPTIONS = ['', 'anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu'] as const;
const BACKEND_LABEL_KEYS: Record<string, string> = {
  anysearch: 'backendAnysearch',
  keenable: 'backendKeenable',
  exa: 'backendExa',
  tavily: 'backendTavily',
  firecrawl: 'backendFirecrawl',
  tinyfish: 'backendTinyfish',
  crawl4ai: 'backendCrawl4ai',
  zhihu: 'backendZhihu',
};
type FieldRendererInput = {
  h: HostReact['createElement'];
  UI: HostPrimitives;
  t: LocaleText;
  draft: Draft;
  disabled: boolean;
};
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
  const inlineHint = (row: SettingsRow) => (row.control === 'menu' || row.control === 'switch' ? undefined : t(fieldHintKey(row.key)));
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
  const fieldShell = (row: SettingsRow, control: RenderNode, stripPrefix = '') =>
    h(
      'div',
      { ...fieldProps(row), className: 'dshws-field-row' },
      h('div', { className: 'dshws-field-copy' }, titleRow(row, false, stripPrefix)),
      h('div', { className: 'dshws-field-control' }, control),
    );
  const valueField = (row: SettingsRow, stripPrefix = '') => {
    const state = draft.field(row.key);
    return h(
      'div',
      { ...fieldProps(row), className: 'dshws-value-field' },
      h(UI.SettingsValueField, {
        id: `dsh-reach-${row.key}`,
        label: labelOf(row, stripPrefix),
        hint: inlineHint(row),
        text: String(state.value ?? ''),
        overridden: state.draft,
        overriddenLabel: t('unsaved'),
        resetLabel: t('undo'),
        invalid: state.invalid,
        invalidLabel: invalidTextOf(row, state),
        numeric: row.kind === 'number',
        disabled,
        onEdit: (text: string) => draft.edit(row.key, text),
        onReset: () => draft.undo(row.key),
      }),
    );
  };
  const menuControl = (row: SettingsRow) =>
    h(UI.ChoiceGroup, {
      value: String(draft.field(row.key).value ?? ''),
      options: (row.options ?? []).map((option) => ({ value: option, label: t(optionLabelKey(option)) })),
      onChange: (value: string) => draft.edit(row.key, value),
      label: t(fieldLabelKey(row.key)),
      disabled,
    });
  const switchField = (row: SettingsRow) =>
    fieldShell(
      row,
      h(UI.Switch, {
        checked: draft.field(row.key).value === true,
        showLabel: false,
        label: t(fieldLabelKey(row.key)),
        disabled,
        onChange: (next: boolean) => draft.edit(row.key, next),
      }),
      '',
    );
  const checkGroupField = (row: SettingsRow, stripPrefix = '') => {
    const selected = new Set(Array.isArray(draft.field(row.key).value) ? (draft.field(row.key).value as string[]) : []);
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
            onChange: (next: boolean) => {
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
  const fieldNode = (row: SettingsRow, stripPrefix = ''): RenderNode => {
    if (row.key === 'fastPrimaryProvider') {
      const value = String(draft.field(row.key).value ?? '');
      return h(
        'div',
        { ...fieldProps(row), className: 'dshws-field-stack' },
        titleRow(row, false, stripPrefix),
        inlineHint(row) ? h('p', { className: 'dshws-field-note dshws-field-stack-note' }, inlineHint(row)) : null,
        h(
          'div',
          { className: 'dshws-checks dshws-provider-chips' },
          h(UI.ChoiceGroup, {
            value: value === '' ? 'none' : value,
            options: PRIMARY_PROVIDER_OPTIONS.map((id) => ({
              value: id === '' ? 'none' : id,
              label: id === '' ? t('optAuto') : t(BACKEND_LABEL_KEYS[id] ?? ''),
            })),
            onChange: (next: string) => draft.edit(row.key, next === 'none' ? '' : next),
            label: t(fieldLabelKey(row.key)),
            disabled,
            className: 'dshws-chip-group',
          }),
        ),
      );
    }
    if (row.control === 'switch') return switchField(row);
    if (row.control === 'menu') return fieldShell(row, menuControl(row), stripPrefix);
    if (row.control === 'checkgroup') return checkGroupField(row, stripPrefix);
    return valueField(row, stripPrefix);
  };
  const primarySettings = () => {
    const fetchMode = rowOf('fetchMode');
    const mode = String(draft.field('searchMode').value ?? 'auto');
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
        h(
          'div',
          { className: 'dshws-primary-mode' },
          h(UI.SegmentedControl, {
            id: 'dsh-reach-search-mode',
            value: mode,
            options: ['auto', 'fast', 'quality'].map((id) => ({ value: id, label: t(optionLabelKey(id)) })),
            onChange: (value: string) => draft.edit('searchMode', String(value)),
            label: t(fieldLabelKey('searchMode')),
            disabled,
          }),
        ),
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
