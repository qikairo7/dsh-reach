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
  renderLogo: (backend: BackendRow, className: string) => RenderNode;
};

const serviceOrder = ['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'http'];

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
  backendConfigured,
  credentialBlock,
  backendActions,
  backendView,
  renderLogo,
}: ServiceRendererInput) {
  const workspaceNarrow = () => {
    const workspace = document.querySelector('[data-service-workspace]');
    return workspace !== null && workspace.clientWidth < 660;
  };

  const focusChoice = (id: string) => {
    setPendingFocus({ id, detail: false });
  };

  const focusDetail = (id: string) => {
    setPendingFocus({ id, detail: true });
  };

  const serviceRow = (backend: BackendRow, selected: boolean) => {
    const view = backendView(backend);
    const showShort = view.status.tone === 'warning' || view.status.key === 'backendCredentialUnknown';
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
        'button',
        {
          type: 'button',
          className: 'dshws-service-select',
          'data-service-choice': backend.id,
          'aria-pressed': selected ? 'true' : 'false',
          'aria-controls': view.detailId,
          ref: (node: HTMLElement | null) => {
            if (node === null) focusNodes.choice.delete(backend.id);
            else focusNodes.choice.set(backend.id, node);
          },
          onClick: () => {
            setSelectedId(backend.id);
            setDrill(true);
            if (workspaceNarrow()) focusDetail(backend.id);
          },
          onKeyDown: (event: { key: string; preventDefault: () => void }) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            const ids = serviceOrder.filter((id) => BACKENDS.some((candidate) => candidate.id === id));
            const index = ids.indexOf(backend.id);
            const next = ids[event.key === 'ArrowDown' ? Math.min(ids.length - 1, index + 1) : Math.max(0, index - 1)];
            if (next === undefined) return;
            setSelectedId(next);
            setDrill(true);
            if (workspaceNarrow()) focusDetail(next);
            else focusChoice(next);
          },
        },
        renderLogo(backend, 'dshws-backend-logo'),
        h(
          'span',
          { className: 'dshws-service-nameblock' },
          h('span', { className: 'dshws-service-name' }, t(backend.labelKey)),
          showShort
            ? h('span', { className: `dshws-service-row-status dshws-service-row-status-${view.status.tone}` }, view.status.text)
            : null,
        ),
        h(
          'span',
          { className: 'dshws-row-arrow', 'aria-hidden': 'true' },
          h(UI.IconChevronDownOutlineRegular, { size: 14, className: 'dshws-chevron dshws-chevron-right' }),
        ),
      ),
      h('span', { id: view.statusId, className: 'dshws-sr-only', role: 'status', 'aria-live': 'polite' }, view.status.text),
      h(UI.Switch, {
        checked: view.enabled,
        label: t('enableBackend', { name: t(backend.labelKey) }),
        disabled,
        describedBy: view.statusId,
        onChange: (next) => {
          draft.edit(backend.toggleKey, next);
        },
      }),
    );
  };

  const serviceDetail = (backend: BackendRow) => {
    const view = backendView(backend);
    const brand = t(backend.labelKey);
    const shownStatus =
      view.status.key === 'backendEnabledUnverified'
        ? t('backendEnabled')
        : view.status.key === 'backendPending'
          ? t('backendPending')
          : view.status.text;
    const keylessLabel = backend.keyKind === 'optional' ? t('backendKeylessSupported') : view.status.text;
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
        renderLogo(backend, 'dshws-backend-logo dshws-detail-logo'),
        h(
          'div',
          { className: 'dshws-detail-titles' },
          h(
            'div',
            { className: 'dshws-detail-title-row' },
            h('h3', { className: 'dshws-detail-title' }, brand),
            view.status.key === 'backendKeylessExact' ? h('span', { className: 'dshws-detail-keyless' }, keylessLabel) : null,
          ),
          view.status.key === 'backendKeylessExact'
            ? null
            : h(
                'span',
                { className: `dshws-status dshws-status-${view.status.tone}` },
                view.status.dot === null ? null : h(UI.StateDot, { state: view.status.dot, size: 8 }),
                shownStatus,
              ),
        ),
      ),
      h('p', { className: 'dshws-service-description' }, t(backend.descKey)),
      backend.refKey !== null
        ? h(
            'p',
            { className: 'dshws-service-hint' },
            t(backend.keyKind === 'optional' && !backendConfigured(backend) ? 'backendIpLimitedHint' : 'accountBillingHint'),
          )
        : null,
      !view.enabled ? h('p', { className: 'dshws-service-hint' }, t('backendDisabledHint')) : null,
      view.mainCredentials ? credentialBlock(backend, view.referenceRow) : null,
      backendActions(backend, view.targets, view.unsaved),
      ...view.mainRows.map((row) => fieldNode(row, brand)),
      view.advancedRows.length === 0 && (!view.referenceRow || view.mainCredentials)
        ? null
        : h(
            'div',
            { className: 'dshws-service-advanced', 'data-service-advanced': backend.id },
            h(
              'button',
              {
                type: 'button',
                className: 'dshws-subtle-toggle',
                'data-service-advanced-toggle': backend.id,
                'aria-expanded': view.advanced,
                'aria-controls': view.advancedId,
                onClick: () => setAdvancedOpen((current) => ({ ...current, [backend.id]: current[backend.id] !== true })),
              },
              h('span', {}, t(view.referenceRow && !view.mainCredentials ? 'serviceKeysAndParameters' : 'serviceAdvanced')),
              h(UI.IconChevronDownOutlineRegular, { size: 14, className: 'dshws-chevron' }),
            ),
            h(
              'div',
              {
                id: view.advancedId,
                className: 'dshws-subgroup',
                'data-service-advanced-panel': backend.id,
                'data-open': view.advanced ? 'true' : 'false',
                'aria-hidden': view.advanced ? undefined : true,
                inert: view.advanced ? undefined : true,
              },
              h(
                'div',
                { className: 'dshws-subgroup-inner' },
                view.referenceRow === undefined ? null : fieldNode(view.referenceRow, brand),
                ...view.advancedRows.map((row) => fieldNode(row, brand)),
                !view.mainCredentials && view.referenceRow !== undefined ? credentialBlock(backend, view.referenceRow) : null,
              ),
            ),
          ),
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
      ordered.find((backend) => backend.id === selectedId) ??
      ordered.find((backend) => draft.field(backend.toggleKey).value === true) ??
      ordered[0];
    return h(
      'section',
      { key: 'services', className: 'dshws-services', 'data-card': 'backends' },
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
