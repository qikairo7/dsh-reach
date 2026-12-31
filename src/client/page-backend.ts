import { credentialReferenceKind, MAX_KEY_REFS } from '../settings.ts';
import { rowOf, SETTINGS_UI } from './catalog.ts';
import type { BackendRow, SettingsRow } from './catalog.ts';
import { keyRefsFor, referenceOf, slotCount } from './draft.ts';
import type { CredentialStatus, Draft } from './draft.ts';
import type { HostPrimitives, HostReact, LocaleText } from './host.ts';
import { verifyTargetsOf } from './page-model.ts';
import type { ActionReading, BackendStatus, BackendView, SetState, VerifyTarget } from './page-types.ts';

type BackendRendererInput = {
  h: HostReact['createElement'];
  UI: HostPrimitives;
  t: LocaleText;
  draft: Draft;
  disabled: boolean;
  credentials: CredentialStatus;
  credentialsError: boolean;
  credentialsRead: boolean;
  verifyReadings: Record<string, ActionReading>;
  slotQuotaReadings: Record<string, ActionReading>;
  pendingActions: Record<string, boolean>;
  requestedSlots: Record<string, number>;
  setRequestedSlots: SetState<Record<string, number>>;
  advancedOpen: Record<string, boolean>;
  messages: Record<string, ActionReading>;
  readQuota: (backend: BackendRow, slotIndex: number) => Promise<void>;
  verify: (target: VerifyTarget) => Promise<void>;
};

export function createBackendRenderers({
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
}: BackendRendererInput) {
  const enabledNow = (backend: BackendRow) =>
    draft.field(backend.toggleKey).value === true || (backend.id === 'x' && draft.field('fxEmbedEnabled').value === true);

  const backendConfigured = (backend: BackendRow) => {
    const reference = referenceOf(backend, draft);
    return credentialReferenceKind(reference) === 'valid' && keyRefsFor(reference).some((ref) => credentials[ref]?.configured === true);
  };

  const backendStatus = (backend: BackendRow, targets: VerifyTarget[]): BackendStatus => {
    const enabled = enabledNow(backend);
    if (!enabled) return { dot: 'idle', tone: 'neutral', key: 'backendOff', text: t('backendOff') };
    const readings = targets.map((target) => verifyReadings[target.key]).filter((entry) => entry !== undefined);
    const failed = readings.filter((entry) => entry.error).length;
    if (failed > 0) {
      return {
        dot: 'warning',
        tone: 'warning',
        key: 'backendProbeFailedCount',
        text: t('backendProbeFailedCount', { count: failed }),
      };
    }
    if (targets.length > 0 && readings.length === targets.length) {
      return { dot: 'done', tone: 'success', key: 'backendProbesPassed', text: t('backendProbesPassed') };
    }
    const verified = targets.filter((target) => verifyReadings[target.key]?.error === false);
    if (verified.length > 0) {
      const search = verified.some((target) => target.capability === 'search');
      const fetch = verified.some((target) => target.capability === 'fetch');
      const key = search && !fetch ? 'backendVerified' : fetch && !search ? 'backendFetchVerified' : 'backendProbesPassed';
      return { dot: 'done', tone: 'success', key, text: t(key) };
    }
    const reference = referenceOf(backend, draft);
    if (backend.keyKind === 'required' && (credentialsRead !== true || credentialsError)) {
      return { dot: null, tone: 'neutral', key: 'backendCredentialUnknown', text: t('backendCredentialUnknown') };
    }
    if (backend.keyKind === 'required' && (reference === '' || !backendConfigured(backend))) {
      return { dot: 'warning', tone: 'warning', key: 'backendPending', text: t('backendPending') };
    }
    if (backend.keyKind === 'none') {
      return { dot: null, tone: 'neutral', key: 'backendKeylessExact', text: t('backendKeylessExact') };
    }
    if (backend.keyKind === 'optional' && !backendConfigured(backend)) {
      return { dot: null, tone: 'neutral', key: 'backendKeylessExact', text: t('backendKeylessExact') };
    }
    return { dot: null, tone: 'neutral', key: 'backendEnabledUnverified', text: t('backendEnabledUnverified') };
  };

  const credentialBlock = (backend: BackendRow, referenceRow: SettingsRow | undefined) => {
    if (referenceRow === undefined) return null;
    const reference = referenceOf(backend, draft);
    const slots = slotCount(backend, reference, credentials, requestedSlots);
    const configured = backendConfigured(backend);
    const unknown = backend.keyKind === 'required' && (credentialsRead !== true || credentialsError);
    const invalidReference = draft.field(referenceRow.key).invalid;
    const stateText = invalidReference
      ? t('credentialReferenceInvalidShort')
      : reference === ''
        ? t('credentialReferenceEmpty')
        : unknown
          ? t('credentialUnknown')
          : configured
            ? t('backendConfigured')
            : backend.keyKind === 'required'
              ? t('backendPending')
              : t('keyOptional');
    const slotNodes = keyRefsFor(reference)
      .slice(0, slots)
      .map((candidate, index) => {
        const slotConfigured = credentials[candidate]?.configured === true;
        const edit = draft.keyState(candidate);
        const stored = slotConfigured && !edit.clear;
        const slotLabel = t('keySlot', { n: index + 1 });
        const slotReading = slotQuotaReadings[`${backend.id}:${index}`];
        const slotPending = pendingActions[`${backend.id}:quota:${index}`] === true;
        return h(
          'div',
          {
            key: candidate,
            className: 'dshws-key-slot',
            'data-secret': `${backend.id}:${index + 1}`,
          },
          stored
            ? h('span', { className: 'dshws-key-saved' }, t('keySlotConfigured', { label: slotLabel }))
            : h(UI.SettingsSecretField, {
                id: `dsh-reach-${backend.id}-key-${index + 1}`,
                label: slotLabel,
                hint: edit.invalid ? t('oneKeyPerBox') : t('keyHint'),
                invalid: edit.invalid,
                text: edit.text,
                disabled,
                configured: slotConfigured && !edit.clear,
                stateLabel: edit.clear ? t('pendingClear') : slotConfigured ? t('configured') : t('notConfigured'),
                onEdit: (text) => draft.keyEdit(candidate, text),
              }),
          h(
            'div',
            { className: 'dshws-key-actions' },
            edit.text === '' ? null : h('span', { className: 'dshws-key-unsaved' }, t('unsaved')),
            h(
              UI.Button,
              {
                variant: 'outline',
                size: 'sm',
                disabled,
                onClick: () => {
                  if (edit.clear) return draft.keyDrop(candidate);
                  if (slotConfigured) return draft.keyClear(candidate);
                  draft.keyEdit(candidate, '');
                  setRequestedSlots((current) => ({ ...current, [backend.id]: Math.max(1, slots - 1) }));
                },
              },
              edit.clear ? t('undo') : t('removeKey'),
            ),
          ),
          backend.quota === true
            ? h(
                'div',
                {
                  className: 'dshws-action',
                  'data-quota-slot': `${backend.id}:${index}`,
                  'data-state': slotReading?.error === true ? 'error' : undefined,
                },
                h(
                  UI.Button,
                  {
                    variant: 'outline',
                    size: 'sm',
                    disabled: disabled || !stored || edit.draft || slotPending,
                    'aria-busy': slotPending,
                    onClick: () => void readQuota(backend, index),
                  },
                  slotPending ? t('quotaLoading') : t('quotaCheckSlot'),
                ),
                h(
                  'span',
                  {
                    className: slotReading?.error === true ? 'dshws-action-status dshws-action-error' : 'dshws-action-status',
                    role: 'status',
                    'aria-live': 'polite',
                  },
                  slotPending ? '' : (slotReading?.text ?? t('quotaSlotNotRead')),
                ),
              )
            : null,
        );
      });
    return h(
      'div',
      { className: 'dshws-credential-block', 'data-key-block': backend.id },
      h('div', { className: 'dshws-credential-state' }, h('span', {}, stateText)),
      ...slotNodes,
      backend.quota === true ? h('p', { className: 'dshws-service-hint', 'data-slot-quota-note': 'true' }, t('quotaSharedNote')) : null,
      h(
        'div',
        { className: 'dshws-key-actions' },
        credentialReferenceKind(reference) !== 'valid' || slots >= MAX_KEY_REFS
          ? null
          : h(
              UI.Button,
              {
                variant: 'outline',
                size: 'sm',
                disabled,
                onClick: () => setRequestedSlots((current) => ({ ...current, [backend.id]: slots + 1 })),
              },
              t('addKey'),
            ),
        keyRefsFor(reference).some((candidate) => credentials[candidate]?.configured === true)
          ? h(
              UI.Button,
              {
                variant: 'outline',
                size: 'sm',
                disabled,
                onClick: () => {
                  for (const candidate of keyRefsFor(reference)) {
                    if (credentials[candidate]?.configured === true) draft.keyClear(candidate);
                  }
                },
              },
              t('clearKeys'),
            )
          : null,
      ),
    );
  };

  const backendActions = (backend: BackendRow, targets: VerifyTarget[], unsaved: boolean) => {
    const reference = referenceOf(backend, draft);
    const configured = backendConfigured(backend);
    const unknown = backend.keyKind === 'required' && (credentialsRead !== true || credentialsError);
    const credentialReady = backend.keyKind !== 'required' || (reference !== '' && !unknown && configured);
    const enabled = enabledNow(backend);
    const targetNodes = targets.map((target) => {
      const pending = pendingActions[target.key] === true;
      const reading = verifyReadings[target.key];
      const available = enabled && (target.enabledKey === undefined || draft.field(target.enabledKey).value === true);
      let hint = reading?.text ?? '';
      if (pending) hint = '';
      else if (!available) hint = t('capabilityOff');
      else if (unsaved) hint = t('saveBeforeProbe');
      else if (!credentialReady) hint = t('backendPending');
      return h(
        'div',
        {
          key: target.key,
          className: 'dshws-action',
          'data-probe': target.key,
          'data-state': reading?.error === true ? 'error' : undefined,
        },
        h(
          UI.Button,
          {
            variant: 'outline',
            size: 'sm',
            disabled: disabled || unsaved || !available || !credentialReady || pending,
            'aria-busy': pending,
            onClick: () => void verify(target),
          },
          pending ? t('verifying') : t(target.labelKey),
        ),
        h(
          'span',
          {
            className: reading?.error === true ? 'dshws-action-status dshws-action-error' : 'dshws-action-status',
            role: 'status',
            'aria-live': 'polite',
          },
          hint,
        ),
      );
    });
    return h(
      'div',
      { className: 'dshws-actions', 'data-backend-actions': backend.id, role: 'group', 'aria-label': t(backend.labelKey) },
      ...targetNodes,
      backend.id === 'anysearch'
        ? h('div', { className: 'dshws-action' }, h('span', { className: 'dshws-action-status' }, t('quotaNoBalance')))
        : null,
    );
  };

  const backendView = (backend: BackendRow): BackendView => {
    const rowsOfBackend = SETTINGS_UI.filter((row) => row.group === `backend:${backend.id}`);
    const referenceRow = backend.refKey === null ? undefined : rowOf(backend.refKey);
    const reference = referenceOf(backend, draft);
    const enabled = enabledNow(backend);
    const targets = verifyTargetsOf(backend);
    const advanced = advancedOpen[backend.id] === true;
    const mainRows = rowsOfBackend.filter(
      (row) => row.level === 'common' && row.key !== backend.refKey && (backend.id === 'x' || row.key !== backend.toggleKey),
    );
    const advancedRows = rowsOfBackend.filter((row) => row.level === 'advanced' && row.key !== referenceRow?.key);
    const mainCredentials = backend.freeAccess === undefined && backend.keyKind === 'required';
    const status = backendStatus(backend, targets);
    const unsaved =
      rowsOfBackend.some((row) => draft.field(row.key).draft) ||
      (reference !== '' && keyRefsFor(reference).some((ref) => draft.keyState(ref).draft));
    const message = messages[backend.id];
    const advancedId = `dsh-reach-service-${backend.id}-advanced`;
    const detailId = `dsh-reach-service-${backend.id}-detail`;
    const statusId = `dsh-reach-${backend.id}-status`;
    return {
      referenceRow,
      enabled,
      targets,
      advanced,
      mainRows,
      advancedRows,
      mainCredentials,
      status,
      unsaved,
      message,
      advancedId,
      detailId,
      statusId,
    };
  };

  return { backendConfigured, credentialBlock, backendActions, backendView };
}
