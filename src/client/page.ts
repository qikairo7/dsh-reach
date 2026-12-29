import type { BackendRow } from './catalog.ts';
import type { LocaleText, PluginCtx, RenderNode } from './host.ts';
import { createAdvancedSettings } from './page-advanced.ts';
import { createBackendRenderers } from './page-backend.ts';
import { createFieldRenderers } from './page-fields.ts';
import { useSettingsPage } from './page-state.ts';
import { createServiceRenderers } from './page-services.ts';
import type { SettingsPageDeps } from './page-types.ts';

export { clearCredentialKeys } from './page-model.ts';

export function createSettingsPage({ React, h, UI }: SettingsPageDeps) {
  function SettingsPage(props: { t: LocaleText; ctx: PluginCtx }) {
    const { t } = props;
    const {
      draft,
      credentials,
      credentialsError,
      credentialsRead,
      keyConflict,
      requestedSlots,
      setRequestedSlots,
      selectedId,
      setSelectedId,
      drill,
      setDrill,
      setPendingFocus,
      focusNodes,
      advancedTab,
      setAdvancedTab,
      advancedOpen,
      setAdvancedOpen,
      openMenu,
      setOpenMenu,
      messages,
      verifyReadings,
      slotQuotaReadings,
      pendingActions,
      verify,
      readQuota,
      savePage,
      saving,
      disabled,
    } = useSettingsPage({ React, t, ctx: props.ctx });

    const renderLogo = (backend: BackendRow, className: string): RenderNode =>
      h('span', {
        className,
        'aria-hidden': 'true',
        dangerouslySetInnerHTML: { __html: backend.logo },
      });

    const { fieldNode, primarySettings } = createFieldRenderers({
      h,
      UI,
      t,
      draft,
      disabled,
      openMenu,
      setOpenMenu,
    });

    const { backendConfigured, credentialBlock, backendActions, backendView } = createBackendRenderers({
      h,
      UI,
      t,
      draft,
      disabled,
      credentials,
      credentialsError,
      credentialsRead,
      verifyReadings,
      slotQuotaReadings,
      pendingActions,
      requestedSlots,
      setRequestedSlots,
      advancedOpen,
      messages,
      readQuota,
      verify,
    });

    const { services } = createServiceRenderers({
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
    });

    const advancedSettings = createAdvancedSettings({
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
    });

    const snapshot = draft.snapshot();
    const pageProps = { 'data-page': 'settings', className: 'dshws-page', lang: t('languageTag') };
    if (snapshot.status === 'loading') {
      return h('section', { ...pageProps, 'aria-busy': true }, h('p', { className: 'dshws-page-note', role: 'status' }, t('loading')));
    }
    if (snapshot.status === 'unavailable') {
      return h('section', pageProps, h('p', { className: 'dshws-page-note', role: 'status' }, t('unavailable')));
    }
    const shell = draft.shell();
    const SAVE_FAILURE_LABEL = {
      credentials: 'saveKeysFailed',
      refused: 'saveFailed',
      conflict: 'saveConflict',
      unreachable: 'saveUnreachable',
    } as const;
    const saveFailureText = () => t(SAVE_FAILURE_LABEL[draft.failureKind ?? 'refused']);
    return h(
      'section',
      pageProps,
      h(UI.SettingsForm, {
        labels: {
          unavailable: t('unavailable'),
          readOnly: t('readOnly'),
          saveFailed: saveFailureText(),
          save: t('save'),
          saving: t('saving'),
        },
        state: { ...shell, failed: false, saving },
        onSave: () => {
          void savePage();
        },
        onDiscard: () => draft.discard(),
        children: [
          primarySettings(),
          credentialsError
            ? h(
                'p',
                { key: 'credentials-error', className: 'dshws-note dshws-note-error dshws-page-alert', role: 'status' },
                t('credentialsFailed'),
              )
            : null,
          keyConflict === null
            ? null
            : h(
                'p',
                {
                  key: 'key-conflict',
                  className: 'dshws-note dshws-note-error dshws-page-alert',
                  role: 'status',
                  'data-key-conflict': true,
                },
                t(keyConflict === 'unreadable' ? 'keyConflictUnreadable' : 'keyChangedElsewhere'),
              ),
          services(),
          advancedSettings(),
          draft.failureKind === null
            ? null
            : h(
                'p',
                {
                  key: 'save-failure',
                  className: 'dshws-note dshws-note-error dshws-page-alert',
                  role: 'alert',
                  'data-save-failure': true,
                },
                saveFailureText(),
              ),
        ].filter((node) => node !== null),
      }),
    );
  }

  return SettingsPage;
}
