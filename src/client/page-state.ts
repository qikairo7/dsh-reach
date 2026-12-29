import { BACKENDS, SETTINGS_UI } from './catalog.ts';
import type { BackendRow } from './catalog.ts';
import { applyKeyPlan, createDraft, keyRefsFor, readCredentialStatus, referenceOf, safeCall, VERIFY_REASON_KEYS } from './draft.ts';
import type { CredentialStatus } from './draft.ts';
import type { HostReact, LocaleText, PluginCtx } from './host.ts';
import { clearCredentialKeys, SETTINGS_NS, verifyTargetsOf } from './page-model.ts';
import type { ActionReading, ActionToken, RuntimeState, VerifyTarget } from './page-types.ts';
import { hostPost, humanizeVerifyError, quotaSlotText, QuotaSlotStatusError } from './probe.ts';

type SettingsStateInput = { React: HostReact; t: LocaleText; ctx: PluginCtx };

export function useSettingsPage({ React, t, ctx }: SettingsStateInput) {
  const [scope] = React.useState(() => ctx.configForms.get(SETTINGS_NS));
  const [draft] = React.useState(() => createDraft(scope));
  draft?.beginRender();
  const [, setVersion] = React.useState(0);
  const [credentials, setCredentials] = React.useState<CredentialStatus>({});
  const [credentialsError, setCredentialsError] = React.useState(false);
  const [credentialsRead, setCredentialsRead] = React.useState(false);
  const [keyConflict, setKeyConflict] = React.useState<'changed' | 'unreadable' | null>(null);
  const [requestedSlots, setRequestedSlots] = React.useState<Record<string, number>>({});
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [drill, setDrill] = React.useState(false);
  const [pendingFocus, setPendingFocus] = React.useState<{ id: string; detail: boolean } | null>(null);
  const [focusNodes] = React.useState(() => ({
    choice: new Map<string, HTMLElement | null>(),
    detail: new Map<string, HTMLElement | null>(),
    back: new Map<string, HTMLElement | null>(),
  }));
  React.useEffect(() => {
    if (pendingFocus === null) return;
    const { id, detail } = pendingFocus;
    if (detail) {
      focusNodes.detail.get(id)?.scrollIntoView({ block: 'start' });
      focusNodes.back.get(id)?.focus();
    } else {
      focusNodes.choice.get(id)?.focus();
    }
    setPendingFocus(null);
  }, [pendingFocus, selectedId, drill]);
  const [advancedTab, setAdvancedTab] = React.useState('search');
  const [advancedOpen, setAdvancedOpen] = React.useState<Record<string, boolean>>({});
  const [openMenu, setOpenMenu] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<Record<string, ActionReading>>({});
  const [verifyReadings, setVerifyReadings] = React.useState<Record<string, ActionReading>>({});
  const [slotQuotaReadings, setSlotQuotaReadings] = React.useState<Record<string, ActionReading>>({});
  const [pendingActions, setPendingActions] = React.useState<Record<string, boolean>>({});
  const [runtime] = React.useState<RuntimeState>(() => ({
    actionSeq: 0,
    active: new Map<string, number>(),
    credentialSeq: 0,
  }));
  const [saveLock] = React.useState(() => ({ active: false }));
  const bump = () => setVersion((value) => value + 1);
  const note = (id: string, text: string, error = false) => setMessages((current) => ({ ...current, [id]: { text, error } }));

  const readCredentials = React.useCallback(async () => {
    const request = ++runtime.credentialSeq;
    const { status, failed } = await readCredentialStatus(ctx, draft);
    if (request !== runtime.credentialSeq) return;
    if (!failed) draft.recordCredentialBaseline(status);
    setCredentials(status);
    setCredentialsError(failed);
    setCredentialsRead(true);
  }, [ctx, draft, runtime]);

  const referenceSignature = BACKENDS.map((backend) => referenceOf(backend, draft)).join('|');

  const clearActions = (keys: readonly string[]) => {
    const stale = new Set(keys);
    for (const key of stale) runtime.active.delete(key);
    setPendingActions((current) => {
      if (!Object.keys(current).some((key) => stale.has(key))) return current;
      return Object.fromEntries(Object.entries(current).filter(([key]) => !stale.has(key)));
    });
  };

  const invalidateBackend = (backend: BackendRow) => {
    const targetKeys = verifyTargetsOf(backend).map((target) => target.key);
    clearActions([...targetKeys, ...[...runtime.active.keys()].filter((key) => key.startsWith(`${backend.id}:quota`))]);
    setVerifyReadings((current) => {
      if (!targetKeys.some((key) => key in current)) return current;
      return Object.fromEntries(Object.entries(current).filter(([key]) => !targetKeys.includes(key)));
    });
    setSlotQuotaReadings((current) => {
      const prefix = `${backend.id}:`;
      if (!Object.keys(current).some((key) => key.startsWith(prefix))) return current;
      return Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(prefix)));
    });
  };

  const invalidateField = (field: string) => {
    const row = SETTINGS_UI.find((candidate) => candidate.key === field);
    for (const backend of BACKENDS) {
      const reference = referenceOf(backend, draft);
      const belongs = row?.group === `backend:${backend.id}` || (reference !== '' && keyRefsFor(reference).includes(field));
      if (belongs) invalidateBackend(backend);
    }
  };

  const invalidateAll = () => {
    runtime.active.clear();
    setPendingActions({});
    setVerifyReadings({});
    setSlotQuotaReadings({});
    setMessages({});
    setKeyConflict(null);
    setOpenMenu(null);
  };

  React.useEffect(() => {
    const offDraft = draft.subscribe((field) => {
      if (field === undefined) invalidateAll();
      else invalidateField(field);
      bump();
    });
    const offScope = scope.subscribe(() => {
      invalidateAll();
      bump();
    });
    return () => {
      offDraft();
      offScope();
    };
  }, [draft, runtime, scope]);

  React.useEffect(() => {
    if (draft.snapshot().status !== 'ready') return;
    void readCredentials();
  }, [draft, readCredentials, referenceSignature]);

  const beginAction = (key: string): ActionToken => {
    runtime.actionSeq += 1;
    runtime.active.set(key, runtime.actionSeq);
    setPendingActions((current) => ({ ...current, [key]: true }));
    return { key, seq: runtime.actionSeq };
  };

  const actionCurrent = (token: ActionToken) => runtime.active.get(token.key) === token.seq;

  const endAction = (token: ActionToken) => {
    if (runtime.active.get(token.key) !== token.seq) return;
    runtime.active.delete(token.key);
    setPendingActions((current) => {
      const next = { ...current };
      delete next[token.key];
      return next;
    });
  };

  const readOnly = draft.snapshot().writable !== true;

  const verify = async (target: VerifyTarget) => {
    if (runtime.active.has(target.key)) return;
    const token = beginAction(target.key);
    try {
      const response = await hostPost('/dsh-reach/health', {
        providerId: target.providerId,
        capability: target.capability,
      });
      const data = await response.json();
      if (!actionCurrent(token)) return;
      if (data?.ok === true) {
        const ms = data.latencyMs === undefined ? '—' : data.latencyMs;
        const slot = Number.isSafeInteger(data.keySlot) && data.keySlot > 0 ? data.keySlot : undefined;
        let text = '';
        if (target.capability === 'fetch') {
          const status = data.statusCode === undefined ? '—' : data.statusCode;
          text = slot === undefined ? t('verifyFetchOk', { ms, status }) : t('verifyFetchOkSlot', { ms, status, slot });
        } else {
          const count = data.count === undefined ? 0 : data.count;
          text = slot === undefined ? t('verifyOk', { ms, count }) : t('verifyOkSlot', { ms, count, slot });
        }
        setVerifyReadings((current) => ({ ...current, [target.key]: { text, error: false } }));
        return;
      }
      const detail = humanizeVerifyError(data);
      const reason = detail.key === undefined || !VERIFY_REASON_KEYS.includes(detail.key) ? detail.text : t(detail.key, detail.params);
      setVerifyReadings((current) => ({
        ...current,
        [target.key]: { text: reason ? t('verifyFailed', { reason }) : t('verifyFailedNoDetail'), error: true },
      }));
    } catch {
      if (!actionCurrent(token)) return;
      setVerifyReadings((current) => ({
        ...current,
        [target.key]: { text: t('verifyFailedNoDetail'), error: true },
      }));
    } finally {
      endAction(token);
    }
  };

  const readQuota = async (backend: BackendRow, slotIndex: number) => {
    const key = `${backend.id}:quota:${slotIndex}`;
    const readingKey = `${backend.id}:${slotIndex}`;
    const token = beginAction(key);
    try {
      const text = await quotaSlotText(backend.id, slotIndex + 1, t);
      if (!actionCurrent(token)) return;
      setSlotQuotaReadings((current) => ({ ...current, [readingKey]: { text, error: false } }));
    } catch (error) {
      if (!actionCurrent(token)) return;
      const reason = error instanceof Error ? error.message : '';
      setSlotQuotaReadings((current) => ({
        ...current,
        [readingKey]: {
          text: error instanceof QuotaSlotStatusError ? reason : reason ? t('quotaFailed', { reason }) : t('quotaUnknown'),
          error: true,
        },
      }));
    } finally {
      endAction(token);
    }
  };

  const credentialOwners = () => {
    const owners = new Map<string, BackendRow>();
    for (const backend of BACKENDS) {
      const reference = referenceOf(backend, draft);
      if (reference === '') continue;
      for (const candidate of keyRefsFor(reference)) owners.set(candidate, backend);
    }
    return owners;
  };

  const noteKey = (owners: Map<string, BackendRow>, ref: string, text: string, error: boolean) => {
    const backend = owners.get(ref);
    if (backend !== undefined) note(backend.id, t(text, { name: t(backend.labelKey) }), error);
  };

  const clearKeyWarnings = () =>
    setMessages((current) => {
      const stale = new Set([t('keyChangedElsewhere'), t('keyConflictUnreadable')]);
      const next: Record<string, ActionReading> = {};
      for (const [id, entry] of Object.entries(current)) if (!stale.has(entry.text)) next[id] = entry;
      return next;
    });

  const liveReferenceSignature = () => BACKENDS.map((backend) => referenceOf(backend, draft)).join('|');

  const savePage = async () => {
    if (saveLock.active) return;
    if (draft.shell().invalid) return;
    saveLock.active = true;
    bump();
    try {
      setKeyConflict(null);
      const report = await draft.save();
      if (report !== 'saved' && report !== 'clean') return;
      if (liveReferenceSignature() !== referenceSignature) {
        setKeyConflict('changed');
        return;
      }
      const owners = credentialOwners();
      const plan = draft.keyPlan();
      if (plan.clears.length === 0 && plan.writes.length === 0) return;
      const current = await readCredentialStatus(ctx, draft);
      if (current.failed) {
        setKeyConflict('unreadable');
        return;
      }
      const drifted = draft.credentialDrift(current.status);
      if (drifted.length > 0) {
        for (const ref of drifted) noteKey(owners, ref, 'keyChangedElsewhere', true);
        if (drifted.some((ref) => !owners.has(ref))) setKeyConflict('changed');
        return;
      }
      const plannedRefs = [...plan.clears, ...plan.writes.map((write) => write.ref)];
      for (const backend of BACKENDS) {
        const reference = referenceOf(backend, draft);
        if (reference === '' || !plannedRefs.some((ref) => keyRefsFor(reference).includes(ref))) continue;
        invalidateBackend(backend);
      }
      const cleared = await clearCredentialKeys(ctx, draft, plan.clears, readCredentials);
      if (!cleared) {
        const failedRef = plan.clears.find((ref) => draft.keyState(ref).draft) ?? plan.clears[plan.clears.length - 1];
        if (failedRef !== undefined) noteKey(owners, failedRef, 'keySaveFailed', true);
        return;
      }
      for (const ref of plan.clears) noteKey(owners, ref, 'clearedKey', false);
      if (plan.writes.length === 0) {
        clearKeyWarnings();
        draft.clearKeyFailure();
        await readCredentials();
        return;
      }
      const written = await applyKeyPlan(
        plan.writes,
        (ref, value) => safeCall(() => ctx.remote.credentials.set(ref, value)),
        (ref) => draft.setCredentialBaseline(ref, true),
      );
      if (written.status === 'failed') {
        draft.recordKeyFailure();
        for (const ref of written.saved) {
          draft.keyDrop(ref);
          noteKey(owners, ref, 'savedKey', false);
        }
        noteKey(owners, written.failed, 'keySaveFailed', true);
        await readCredentials();
        return;
      }
      clearKeyWarnings();
      draft.clearKeyFailure();
      for (const write of plan.writes) {
        draft.keyDrop(write.ref);
        noteKey(owners, write.ref, 'savedKey', false);
      }
      await readCredentials();
    } finally {
      saveLock.active = false;
      bump();
    }
  };

  const saving = draft.shell().saving || saveLock.active;
  const disabled = readOnly || saving;

  return {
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
  };
}
