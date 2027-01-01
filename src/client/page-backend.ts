import { credentialReferenceKind, MAX_KEY_REFS } from '../settings.ts';
import { rowOf, SETTINGS_UI } from './catalog.ts';
import type { BackendRow, SettingsRow } from './catalog.ts';
import { keyRefsFor, referenceOf, slotCount } from './draft.ts';
import type { CredentialStatus, Draft } from './draft.ts';
import type { HostPrimitives, HostReact, LocaleText, RenderNode } from './host.ts';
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
  const configuredCountOf = (backend: BackendRow) => {
    const reference = referenceOf(backend, draft);
    return keyRefsFor(reference).reduce((sum, ref) => sum + (credentials[ref]?.configured === true ? 1 : 0), 0);
  };
  const backendStatus = (backend: BackendRow, targets: VerifyTarget[]): BackendStatus => {
    if (!enabledNow(backend)) return { dot: 'idle', tone: 'neutral', key: 'backendOff', text: t('backendOff') };
    const readings = targets.map((target) => verifyReadings[target.key]).filter((entry) => entry !== undefined);
    const failed = readings.filter((entry) => entry.error).length;
    if (failed > 0)
      return { dot: 'error', tone: 'error', key: 'backendProbeFailedCount', text: t('backendProbeFailedCount', { count: failed }) };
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
    if (backend.keyKind === 'required' && (credentialsRead !== true || credentialsError)) {
      return { dot: 'idle', tone: 'neutral', key: 'backendCredentialUnknown', text: t('credentialUnknown') };
    }
    if (backend.keyKind === 'required' && !backendConfigured(backend)) {
      return { dot: 'warning', tone: 'warning', key: 'backendPending', text: t('backendPending') };
    }
    return { dot: 'done', tone: 'success', key: 'backendReady', text: t('backendReady') };
  };
  const quotaNode = (backend: BackendRow, index: number, stored: boolean) => {
    if (backend.quota !== true || !stored) return null;
    const reading = slotQuotaReadings[`${backend.id}:${index}`];
    const slotPending = pendingActions[`${backend.id}:quota:${index}`] === true;
    return h(
      'div',
      {
        className: 'dshws-quota-node',
        'data-quota-slot': `${backend.id}:${index}`,
        'data-state': reading?.error === true ? 'error' : undefined,
      },
      h(
        UI.Button,
        {
          variant: 'ghost',
          size: 'sm',
          disabled: disabled || !stored || slotPending,
          'aria-busy': slotPending,
          onClick: () => void readQuota(backend, index),
        },
        slotPending ? t('quotaLoading') : t('quotaCheckSlot'),
      ),
      reading?.text
        ? h(
            'span',
            {
              className: reading.error ? 'dshws-quota-inline dshws-action-error' : 'dshws-quota-inline',
              role: 'status',
              'aria-live': 'polite',
            },
            reading.text,
          )
        : null,
    );
  };
  const credentialBlock = (backend: BackendRow, referenceRow: SettingsRow | undefined): RenderNode => {
    if (referenceRow === undefined) return null;
    const reference = referenceOf(backend, draft);
    const refs = keyRefsFor(reference);
    const slots = slotCount(backend, reference, credentials, requestedSlots);
    const configuredCount = configuredCountOf(backend);
    const unknown = backend.keyKind === 'required' && (credentialsRead !== true || credentialsError);
    const slotNodes = refs.slice(0, slots).map((candidate, index) => {
      const slotConfigured = credentials[candidate]?.configured === true;
      const edit = draft.keyState(candidate);
      const stored = slotConfigured && !edit.draft && !edit.clear;
      const slotLabel = t('keySlot', { n: index + 1 });
      const onRemove = () => {
        if (edit.clear) draft.keyDrop(candidate);
        else if (slotConfigured) draft.keyClear(candidate);
        else {
          draft.keyEdit(candidate, '');
          setRequestedSlots((current) => ({ ...current, [backend.id]: Math.max(1, slots - 1) }));
        }
      };
      return h(
        'div',
        {
          key: candidate,
          className: 'dshws-key-slot',
          'data-secret': `${backend.id}:${index + 1}`,
          'data-stored': stored ? 'true' : 'false',
        },
        h(
          'div',
          { className: 'dshws-key-main' },
          stored
            ? h('div', { className: 'dshws-key-saved dshws-key-status-saved' }, t('keySlotConfigured', { label: slotLabel }))
            : h(UI.SettingsSecretField, {
                id: `dsh-reach-${backend.id}-key-${index + 1}`,
                label: slotLabel,
                hint: edit.invalid ? t('oneKeyPerBox') : undefined,
                invalid: edit.invalid,
                text: edit.text,
                disabled,
                configured: slotConfigured && !edit.clear,
                stateLabel: edit.clear ? t('pendingClear') : slotConfigured ? t('configured') : t('notConfigured'),
                onEdit: (text: string) => draft.keyEdit(candidate, text),
              }),
          edit.clear
            ? h('span', { className: 'dshws-key-clear-note', 'data-key-state': 'pending-clear' }, t('pendingClear'))
            : edit.text !== '' && edit.draft
              ? h('span', { className: 'dshws-key-unsaved', 'data-key-state': 'unsaved' }, t('unsaved'))
              : null,
        ),
        h(
          'div',
          { className: 'dshws-key-actions' },
          quotaNode(backend, index, stored),
          edit.clear
            ? h(UI.Button, { variant: 'ghost', size: 'sm', disabled, onClick: onRemove }, t('undo'))
            : stored || slots > 1 || edit.text !== ''
              ? h(UI.Button, { variant: 'ghost', size: 'sm', disabled, onClick: onRemove }, t('removeKey'))
              : null,
        ),
      );
    });
    const content = h(
      'div',
      { className: 'dshws-credential-block', 'data-key-block': backend.id },
      slotNodes,
      h(
        'div',
        { className: 'dshws-credential-footer' },
        h(
          'span',
          { className: 'dshws-credential-state' },
          draft.field(referenceRow.key).invalid
            ? t('credentialReferenceInvalidShort')
            : unknown
              ? t('credentialUnknown')
              : configuredCount > 0
                ? t('keyCountSaved', { count: configuredCount })
                : backend.keyKind === 'optional'
                  ? t('keyOptional')
                  : t('keyRequiredHint'),
        ),
        h(
          'div',
          { className: 'dshws-key-actions' },
          credentialReferenceKind(reference) === 'valid' && slots < MAX_KEY_REFS
            ? h(
                UI.Button,
                {
                  variant: 'outline',
                  size: 'sm',
                  disabled,
                  onClick: () => setRequestedSlots((current) => ({ ...current, [backend.id]: slots + 1 })),
                },
                t('addKey'),
              )
            : null,
          configuredCount > 0
            ? h(
                UI.Button,
                {
                  variant: 'ghost',
                  size: 'sm',
                  disabled,
                  onClick: () => {
                    for (const candidate of refs) if (credentials[candidate]?.configured === true) draft.keyClear(candidate);
                  },
                },
                t('clearKeys'),
              )
            : null,
        ),
      ),
      backend.quota === true && configuredCount > 0
        ? h('p', { className: 'dshws-service-hint', 'data-slot-quota-note': 'true' }, t('quotaSharedNote'))
        : null,
    );
    return content;
  };
  const backendActions = (backend: BackendRow, targets: VerifyTarget[], unsaved: boolean) => {
    const reference = referenceOf(backend, draft);
    const unknown = backend.keyKind === 'required' && (credentialsRead !== true || credentialsError);
    const credentialReady = backend.keyKind !== 'required' || (reference !== '' && !unknown && backendConfigured(backend));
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
    );
  };
  const backendView = (backend: BackendRow): BackendView => {
    const rowsOfBackend = SETTINGS_UI.filter((row) => row.group === `backend:${backend.id}`);
    const referenceRow = backend.refKey === null ? undefined : rowOf(backend.refKey);
    const enabled = enabledNow(backend);
    const targets = verifyTargetsOf(backend);
    const mainRows = rowsOfBackend.filter(
      (row) => row.level === 'common' && row.key !== backend.refKey && (backend.id === 'x' || row.key !== backend.toggleKey),
    );
    const advancedRows = rowsOfBackend.filter((row) => row.level === 'advanced' && row.key !== referenceRow?.key);
    const mainCredentials = backend.keyKind === 'required';
    const unsaved =
      rowsOfBackend.some((row) => draft.field(row.key).draft) ||
      (referenceOf(backend, draft) !== '' && keyRefsFor(referenceOf(backend, draft)).some((ref) => draft.keyState(ref).draft));
    return {
      referenceRow,
      enabled,
      targets,
      advanced: advancedOpen[backend.id] === true,
      mainRows,
      advancedRows,
      mainCredentials,
      status: backendStatus(backend, targets),
      unsaved,
      message: messages[backend.id],
      advancedId: `dsh-reach-service-${backend.id}-advanced`,
      detailId: `dsh-reach-service-${backend.id}-detail`,
      statusId: `dsh-reach-${backend.id}-status`,
    };
  };
  return { backendConfigured, credentialBlock, backendActions, backendView };
}
