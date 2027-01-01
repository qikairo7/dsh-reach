import { BACKENDS } from './catalog.ts';
import type { BackendRow, SettingsRow } from './catalog.ts';
import type { Draft } from './draft.ts';
import type { HostPrimitives, HostReact, LocaleText, RenderNode } from './host.ts';
import type { BackendView, FocusNodes, SetState, VerifyTarget } from './page-types.ts';
type ServiceRendererInput = {
  h: HostReact['createElement'];
  UI: HostPrimitives;
  t: LocaleText;
  draft: Draft;
  disabled: boolean;
  selectedId: string | null;
  setSelectedId: SetState<string | null>;
  drill: boolean;
  setDrill: SetState<boolean>;
  setPendingFocus: SetState<{ id: string; detail: boolean } | null>;
  focusNodes: FocusNodes;
  setAdvancedOpen: SetState<Record<string, boolean>>;
  fieldNode: (row: SettingsRow, stripPrefix?: string) => RenderNode;
  backendConfigured: (backend: BackendRow) => boolean;
  credentialBlock: (backend: BackendRow, referenceRow: SettingsRow | undefined) => RenderNode;
  backendActions: (backend: BackendRow, targets: VerifyTarget[], unsaved: boolean) => RenderNode;
  backendView: (backend: BackendRow) => BackendView;
};
const serviceOrder = ['tavily', 'exa', 'anysearch', 'keenable', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'x', 'http'];
export function createServiceRenderers({
  h,
  UI,
  t,
  draft,
  disabled,
  selectedId,
  setSelectedId,
  drill,
  setDrill,
  setPendingFocus,
  focusNodes,
  setAdvancedOpen,
  fieldNode,
  credentialBlock,
  backendActions,
  backendView,
}: ServiceRendererInput) {
  const focusChoice = (id: string) => setPendingFocus({ id, detail: false });
  const focusDetail = (id: string) => setPendingFocus({ id, detail: true });
  const serviceRow = (backend: BackendRow, selected: boolean) => {
    const view = backendView(backend);
    const brand = t(backend.labelKey);
    const abnormal = view.status.tone === 'warning' || view.status.tone === 'error';
    return h(
      'div',
      {
        key: backend.id,
        className: selected ? 'dshws-service-row dshws-service-row-selected' : 'dshws-service-row',
        'data-service-row': backend.id,
        'data-backend': backend.id,
        'data-key-tier': backend.keyKind,
        'data-selected': selected ? 'true' : 'false',
      },
      h(
        'div',
        { className: 'dshws-service-copy' },
        h(
          'button',
          {
            type: 'button',
            className: 'dshws-service-select',
            'data-service-choice': backend.id,
            'aria-pressed': selected ? 'true' : 'false',
            'aria-controls': view.detailId,
            title: view.status.text,
            ref: (node: HTMLElement | null) => {
              if (node === null) focusNodes.choice.delete(backend.id);
              else focusNodes.choice.set(backend.id, node);
            },
            onClick: () => {
              setSelectedId(backend.id);
              setDrill(true);
              focusDetail(backend.id);
            },
            onKeyDown: (event: { key: string; preventDefault: () => void }) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              const ids = serviceOrder.filter((id) => BACKENDS.some((candidate) => candidate.id === id));
              const index = ids.indexOf(backend.id);
              const next = ids[event.key === 'ArrowDown' ? Math.min(ids.length - 1, index + 1) : Math.max(0, index - 1)];
              if (next === undefined) return;
              setSelectedId(next);
              focusChoice(next);
            },
          },
          h('span', { className: 'dshws-service-nameblock' }, h('span', { className: 'dshws-service-name' }, brand)),
        ),
        abnormal
          ? h(
              'span',
              {
                className:
                  view.status.tone === 'error'
                    ? 'dshws-service-note dshws-service-meta-error'
                    : view.status.tone === 'warning'
                      ? 'dshws-service-note dshws-service-meta-warn'
                      : 'dshws-service-note',
              },
              view.status.text,
            )
          : null,
      ),
      h('span', { id: view.statusId, className: 'dshws-sr-only', role: 'status', 'aria-live': 'polite' }, view.status.text),
      h(
        'span',
        { className: 'dshws-service-row-switch' },
        h(UI.Switch, {
          checked: draft.field(backend.toggleKey).value === true,
          showLabel: false,
          label: t('enableBackend', { name: brand }),
          disabled,
          describedBy: view.statusId,
          onChange: (next: boolean) => {
            draft.edit(backend.toggleKey, next);
          },
        }),
      ),
    );
  };
  const serviceDetail = (backend: BackendRow) => {
    const view = backendView(backend);
    const brand = t(backend.labelKey);
    const orderedCommon = view.mainRows;
    return h(
      'div',
      {
        key: backend.id,
        id: view.detailId,
        className: 'dshws-detail',
        'data-service-detail': backend.id,
        ref: (node: HTMLElement | null) => {
          if (node === null) focusNodes.detail.delete(backend.id);
          else focusNodes.detail.set(backend.id, node);
        },
      },
      h(
        'button',
        {
          type: 'button',
          className: 'dshws-back-button',
          'data-service-back': 'true',
          ref: (node: HTMLElement | null) => {
            if (node === null) focusNodes.back.delete(backend.id);
            else focusNodes.back.set(backend.id, node);
          },
          onClick: () => {
            setDrill(false);
            focusChoice(backend.id);
          },
        },
        t('backToServices'),
      ),
      h(
        'div',
        { className: 'dshws-detail-head' },
        h(
          'div',
          { className: 'dshws-detail-titles' },
          h(
            'div',
            { className: 'dshws-detail-title-row' },
            h('h3', { className: 'dshws-detail-title' }, brand),
            view.status.tone === 'warning' || view.status.tone === 'error'
              ? h('span', { className: `dshws-status dshws-status-${view.status.tone}` }, view.status.text)
              : null,
          ),
          h('p', { className: 'dshws-service-description' }, t(backend.descKey)),
        ),
      ),
      view.targets.length > 0 ? h('div', { className: 'dshws-verify-section' }, backendActions(backend, view.targets, view.unsaved)) : null,
      view.mainCredentials
        ? h(
            'section',
            { className: 'dshws-section-block', 'aria-label': t('serviceKeysSection') },
            h('h4', { className: 'dshws-block-title' }, t('serviceKeysSection')),
            credentialBlock(backend, view.referenceRow),
          )
        : null,
      orderedCommon.length > 0
        ? h(
            'section',
            { className: 'dshws-section-block', 'aria-label': t('serviceCapabilitiesSection') },
            h('h4', { className: 'dshws-block-title' }, t('serviceCapabilitiesSection')),
            ...orderedCommon.map((row) => fieldNode(row, brand)),
          )
        : null,
      view.referenceRow !== undefined || view.advancedRows.length > 0
        ? h(
            'div',
            { className: 'dshws-service-advanced', 'data-service-advanced': backend.id },
            h(
              UI.Disclosure,
              {
                open: view.advanced,
                onOpenChange: (next: boolean) => setAdvancedOpen((current) => ({ ...current, [backend.id]: next })),
                panelId: view.advancedId,
                triggerAttrs: { 'data-service-advanced-toggle': backend.id },
                trigger: h('span', null, t(view.referenceRow && !view.mainCredentials ? 'serviceKeysAndParameters' : 'serviceAdvanced')),
              },
              view.referenceRow === undefined ? null : fieldNode(view.referenceRow, brand),
              ...view.advancedRows.map((row) => fieldNode(row, brand)),
              view.mainCredentials ? null : credentialBlock(backend, view.referenceRow),
            ),
          )
        : null,
      view.message === undefined
        ? null
        : h(
            'p',
            {
              role: 'status',
              'aria-live': 'polite',
              className: view.message.error ? 'dshws-message dshws-message-error' : 'dshws-message',
              'data-message': backend.id,
            },
            view.message.text,
          ),
    );
  };
  const services = () => {
    const ordered = serviceOrder
      .map((id) => BACKENDS.find((backend) => backend.id === id))
      .filter((backend): backend is BackendRow => backend !== undefined);
    const enabledCount = ordered.filter((backend) => draft.field(backend.toggleKey).value === true).length;
    const selected =
      ordered.find((backend) => backend.id === selectedId) ?? ordered.find((backend) => backend.id === 'tavily') ?? ordered[0];
    return h(
      'section',
      { key: 'services', className: 'dshws-services-section', 'data-card': 'backends' },
      h(
        'div',
        { className: 'dshws-services-head' },
        h('h2', { className: 'dshws-section-title' }, t('servicesTitle')),
        h('span', { className: 'dshws-services-count', 'data-enabled-count': 'true' }, t('enabledCount', { count: enabledCount })),
      ),
      h(
        'div',
        { className: 'dshws-workspace', 'data-service-workspace': 'true', 'data-drill': drill ? 'true' : 'false' },
        h(
          'div',
          { className: 'dshws-service-list', 'data-service-list': 'true', role: 'group', 'aria-label': t('servicesTitle') },
          ...ordered.map((backend) => serviceRow(backend, backend.id === selected?.id)),
        ),
        selected === undefined ? null : serviceDetail(selected),
      ),
    );
  };
  return { services };
}
