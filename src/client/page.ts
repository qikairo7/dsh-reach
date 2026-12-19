import { credentialReferenceKind, MAX_KEY_REFS } from '../settings.ts';
import { BACKENDS, CAPABILITY_CREDENTIALS, CARDS, SETTINGS_UI, rowOf } from './catalog.ts';
import type { BackendRow, SettingsRow } from './catalog.ts';
import { readCredentialStatus, applyKeyPlan, createDraft, referenceOf, slotCount } from './draft.ts';
import { isOk, keyRefsFor, safeCall, VERIFY_REASON_KEYS } from './draft.ts';
import type { CredentialStatus, DraftField } from './draft.ts';
import { failureClassKey, fieldHintKey, fieldLabelKey, groupTitleKey, optionLabelKey } from './locale.ts';
import {
  quotaSlotText,
  QuotaSlotStatusError,
  hostPost,
  humanizeVerifyError,
  fetchTavilyConfirmation,
  tavilyPaygoMarkerRef,
} from './probe.ts';
import type { HostPrimitives, HostReact, LocaleText, PluginCtx, RenderNode } from './host.ts';

const SETTINGS_NS = 'web-search-router';
const QUICK_FIELDS = new Set(['searchMode', 'cloudFetchEnabled']);

type MenuState = { items: Array<{ id: string; label: string }>; label: string; open: boolean; disabled?: boolean };

type ActionToken = { key: string; seq: number };

type ActionReading = { text: string; error: boolean };

type PaygoSnapshot = { token: string; confirmed: boolean; ref: string; slot: number };

type RuntimeState = {
  actionSeq: number;
  active: Map<string, number>;
  credentialSeq: number;
};

type VerifyTarget = {
  key: string;
  providerId: string;
  capability: 'search' | 'fetch';
  labelKey: string;
  enabledKey?: string;
};

type SettingsPageDeps = { React: HostReact; h: HostReact['createElement']; UI: HostPrimitives };

const verifyTargetsOf = (backend: BackendRow): VerifyTarget[] => {
  const rows = SETTINGS_UI.filter((row) => row.group === `backend:${backend.id}`);
  if (backend.special === 'searchMode') {
    return [
      {
        key: `${backend.id}:zhihu:search`,
        providerId: 'zhihu',
        capability: 'search',
        labelKey: 'probeZhihuGlobal',
        enabledKey: 'zhihuSearchEnabled',
      },
      {
        key: `${backend.id}:zhihu-site:search`,
        providerId: 'zhihu-site',
        capability: 'search',
        labelKey: 'probeZhihuSite',
        enabledKey: 'zhihuSearchEnabled',
      },
    ];
  }
  if (backend.capability === 'fetch') {
    return [{ key: `${backend.id}:fetch`, providerId: backend.id, capability: 'fetch', labelKey: 'probeFetch' }];
  }
  const searchRow = rows.find((row) => row.key.endsWith('SearchEnabled'));
  const fetchRow = rows.find((row) => row.key.endsWith('FetchEnabled'));
  const targets: VerifyTarget[] = [];
  if (searchRow !== undefined) {
    targets.push({
      key: `${backend.id}:search`,
      providerId: backend.id,
      capability: 'search',
      labelKey: 'probeSearch',
      enabledKey: searchRow.key,
    });
  }
  if (fetchRow !== undefined) {
    targets.push({
      key: `${backend.id}:fetch`,
      providerId: backend.id,
      capability: 'fetch',
      labelKey: 'probeFetch',
      enabledKey: fetchRow.key,
    });
  }
  return targets.length > 0
    ? targets
    : [{ key: `${backend.id}:search`, providerId: backend.id, capability: 'search', labelKey: 'probeSearch' }];
};

export function createSettingsPage({ React, h, UI }: SettingsPageDeps) {
  function SettingsPage(props: { t: LocaleText; ctx: PluginCtx }) {
    const { t } = props;
    const ctx = props.ctx;
    const [scope] = React.useState(() => ctx.configForms.get(SETTINGS_NS));
    const [draft] = React.useState(() => createDraft(scope));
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
    const [paygoSnapshots, setPaygoSnapshots] = React.useState<Record<string, PaygoSnapshot>>({});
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
      clearActions([
        ...targetKeys,
        ...[...runtime.active.keys()].filter((key) => key.startsWith(`${backend.id}:quota`) || key.startsWith(`${backend.id}:paygo:`)),
      ]);
      setVerifyReadings((current) => {
        if (!targetKeys.some((key) => key in current)) return current;
        return Object.fromEntries(Object.entries(current).filter(([key]) => !targetKeys.includes(key)));
      });
      setSlotQuotaReadings((current) => {
        const prefix = `${backend.id}:`;
        if (!Object.keys(current).some((key) => key.startsWith(prefix))) return current;
        return Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(prefix)));
      });
      setPaygoSnapshots((current) => {
        const prefix = `${backend.id}:`;
        if (!Object.keys(current).some((key) => key.startsWith(prefix))) return current;
        return Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(prefix)));
      });
    };

    const invalidateField = (field: string) => {
      if (field === 'cloudFetchEnabled') {
        const fetchKeys = BACKENDS.filter((backend) => backend.id !== 'http').flatMap((backend) =>
          verifyTargetsOf(backend)
            .filter((target) => target.capability === 'fetch')
            .map((target) => target.key),
        );
        clearActions(fetchKeys);
        setVerifyReadings((current) => {
          if (!fetchKeys.some((key) => key in current)) return current;
          return Object.fromEntries(Object.entries(current).filter(([key]) => !fetchKeys.includes(key)));
        });
        return;
      }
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
        if (backend.id === 'tavily') observePaygo(slotIndex, loadPaygo(slotIndex));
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

    const paygoKey = (index: number) => `tavily:${index}`;
    const paygoActionKey = (index: number) => `tavily:paygo:${index}`;
    const observePaygo = (index: number, task: Promise<void>) => {
      task.catch(() => {
        setPaygoSnapshots((current) => {
          const key = paygoKey(index);
          if (!(key in current)) return current;
          const next = { ...current };
          delete next[key];
          return next;
        });
        note('tavily', t('tavilyPaygoFailed'), true);
      });
    };
    const loadPaygo = async (index: number) => {
      const token = beginAction(paygoActionKey(index));
      try {
        const snapshot = await fetchTavilyConfirmation(index + 1);
        if (!actionCurrent(token)) return;
        const backend = BACKENDS.find((candidate) => candidate.id === 'tavily');
        const ref = backend === undefined ? '' : referenceOf(backend, draft);
        if (!ref || !snapshot.token) throw new Error();
        setPaygoSnapshots((current) => ({
          ...current,
          [paygoKey(index)]: { ...snapshot, ref, slot: index + 1 },
        }));
      } catch {
        if (actionCurrent(token)) {
          setPaygoSnapshots((current) => {
            if (!(paygoKey(index) in current)) return current;
            const next = { ...current };
            delete next[paygoKey(index)];
            return next;
          });
          note('tavily', t('tavilyPaygoFailed'), true);
        }
      } finally {
        endAction(token);
      }
    };

    React.useEffect(() => {
      if (!credentialsRead || credentialsError) return;
      const backend = BACKENDS.find((candidate) => candidate.id === 'tavily');
      if (backend === undefined) return;
      const ref = referenceOf(backend, draft);
      if (!ref || draft.field('tavilyApiKeyEnv').draft || draft.field('tavilyBaseURL').draft) return;
      keyRefsFor(ref).forEach((candidate, index) => {
        if (
          credentials[candidate]?.configured === true &&
          !draft.keyState(candidate).draft &&
          paygoSnapshots[paygoKey(index)] === undefined &&
          pendingActions[paygoActionKey(index)] !== true
        ) {
          observePaygo(index, loadPaygo(index));
        }
      });
    }, [credentials, credentialsError, credentialsRead, referenceSignature]);

    const togglePaygo = async (index: number, next: boolean) => {
      const backend = BACKENDS.find((candidate) => candidate.id === 'tavily');
      if (backend === undefined) return;
      const key = paygoKey(index);
      const ref = referenceOf(backend, draft);
      const candidate = keyRefsFor(ref)[index] ?? '';
      const snapshot = paygoSnapshots[key];
      const marker = tavilyPaygoMarkerRef(index + 1);
      const token = beginAction(paygoActionKey(index));
      const same = () =>
        referenceOf(backend, draft) === ref && credentials[candidate]?.configured === true && !draft.keyState(candidate).draft;
      try {
        if (!next) {
          const removed = await safeCall(() => ctx.remote.credentials.unset(marker));
          if (!actionCurrent(token)) return;
          if (!isOk(removed)) throw new Error();
          setPaygoSnapshots((current) => {
            if (!(key in current)) return current;
            const nextState = { ...current };
            delete nextState[key];
            return nextState;
          });
          setSlotQuotaReadings((current) => {
            const state = { ...current };
            delete state[key];
            return state;
          });
          return;
        }
        if (!snapshot?.token || snapshot.ref !== ref || snapshot.slot !== index + 1 || !same()) throw new Error();
        const written = await safeCall(() => ctx.remote.credentials.set(marker, snapshot.token));
        if (!actionCurrent(token)) {
          await safeCall(() => ctx.remote.credentials.unset(marker));
          return;
        }
        if (!isOk(written)) throw new Error();
        const back = await fetchTavilyConfirmation(index + 1).catch(() => null);
        if (!actionCurrent(token)) {
          await safeCall(() => ctx.remote.credentials.unset(marker));
          return;
        }
        if (back?.confirmed === true && same()) {
          setPaygoSnapshots((current) => ({
            ...current,
            [key]: { ...snapshot, token: back.token || snapshot.token, confirmed: true },
          }));
          return;
        }
        await safeCall(() => ctx.remote.credentials.unset(marker));
        throw new Error();
      } catch {
        if (actionCurrent(token)) {
          setPaygoSnapshots((current) => {
            if (!(key in current)) return current;
            const nextState = { ...current };
            delete nextState[key];
            return nextState;
          });
          note('tavily', t('tavilyPaygoFailed'), true);
        }
      } finally {
        endAction(token);
      }
    };

    const clearPaygoMarkers = async (slots: readonly number[]) => {
      for (const slot of [...new Set(slots)]) {
        const marker = tavilyPaygoMarkerRef(slot);
        const removed = await safeCall(() => ctx.remote.credentials.unset(marker));
        if (!isOk(removed)) {
          note('tavily', t('tavilyPaygoFailed'), true);
          return false;
        }
        clearActions([paygoActionKey(slot - 1)]);
        setPaygoSnapshots((current) => {
          const key = paygoKey(slot - 1);
          if (!(key in current)) return current;
          const next = { ...current };
          delete next[key];
          return next;
        });
      }
      return true;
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
        const tavily = BACKENDS.find((backend) => backend.id === 'tavily');
        if (
          tavily !== undefined &&
          (draft.field('tavilyApiKeyEnv').draft || draft.field('tavilyBaseURL').draft) &&
          !(await clearPaygoMarkers(Array.from({ length: MAX_KEY_REFS }, (_, index) => index + 1)))
        ) {
          return;
        }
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
        if (tavily !== undefined) {
          const refs = keyRefsFor(referenceOf(tavily, draft));
          const slots = refs.flatMap((ref, index) => (plannedRefs.includes(ref) ? [index + 1] : []));
          if (!(await clearPaygoMarkers(slots))) return;
        }
        for (const ref of plan.clears) {
          const result = await safeCall(() => ctx.remote.credentials.unset(ref));
          if (!isOk(result)) {
            draft.recordKeyFailure();
            noteKey(owners, ref, 'keySaveFailed', true);
            return;
          }
          draft.setCredentialBaseline(ref, false);
          draft.keyDrop(ref);
          noteKey(owners, ref, 'clearedKey', false);
        }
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

    const backendConfigured = (backend: BackendRow) => {
      const reference = referenceOf(backend, draft);
      return credentialReferenceKind(reference) === 'valid' && credentials[reference]?.configured === true;
    };

    const visible = (row: SettingsRow) => {
      if (draft.field(row.key).draft) return true;
      const quality = draft.field('searchMode').value === 'quality';
      const clean = draft.field('fetchMode').value === 'clean';
      if (row.key === 'cleanExtractProviders' || row.key === 'cleanFetchOrder') return clean;
      if (row.key === 'fetchOrder') return !clean;
      if (row.key === 'officialDocsEnabled' || row.key === 'newsFreshnessEnabled' || row.key.startsWith('enrich')) return quality;
      if (row.group === 'quality') return row.key.startsWith('fast') ? !quality : quality;
      return true;
    };

    const fieldProps = (row: SettingsRow) => ({ key: row.key, 'data-field': row.key, hidden: !visible(row) });

    const helpButton = (row: SettingsRow) =>
      h(
        UI.Tooltip,
        {
          key: 'help',
          label: t(fieldHintKey(row.key)),
          side: 'top',
          portal: false,
          openOnClick: true,
          maxWidth: 320,
        },
        h(
          'button',
          {
            type: 'button',
            className: 'dshws-help',
            'aria-label': t('fieldHelp', { name: t(fieldLabelKey(row.key)) }),
          },
          h(UI.IconInfoOutlineRegular, { size: 14 }),
        ),
      );

    const labelOf = (row: SettingsRow, stripPrefix = '') => {
      const raw = t(fieldLabelKey(row.key));
      if (stripPrefix === '' || !raw.startsWith(stripPrefix)) return raw;
      return raw.slice(stripPrefix.length).replace(/^[ :：]+/u, '');
    };

    const titleRow = (row: SettingsRow, asLabel = false, stripPrefix = '') =>
      h(
        'div',
        { className: 'dshws-field-title' },
        h(
          asLabel ? 'label' : 'span',
          { className: 'dshws-field-label', ...(asLabel ? { htmlFor: `dsh-reach-${row.key}` } : {}) },
          labelOf(row, stripPrefix),
        ),
        helpButton(row),
      );

    const capabilityMissingKey = (key: string) => {
      const requirement = CAPABILITY_CREDENTIALS.find((entry) => entry.key === key);
      if (requirement === undefined || requirement.keyless === true) return false;
      if (credentialsRead !== true) return false;
      if (draft.field(key).value !== true) return false;
      const reference = String(draft.field(requirement.referenceField).value ?? '');
      return reference === '' || credentials[reference]?.configured !== true;
    };

    const invalidTextOf = (row: SettingsRow, state: DraftField) => {
      if (row.kind === 'order') return t('orderInvalid', { ids: state.unknown.join(', ') });
      if (state.invalidReason === 'credential-ref') return t('credentialReferenceInvalid');
      if (state.invalidReason === 'integer') return t('numberIntegerInvalid');
      if (row.min !== undefined && row.max !== undefined) return t('numberRangeInvalid', { min: row.min, max: row.max });
      return t('numberInvalid');
    };

    const selectMenu = (row: SettingsRow, state: DraftField, { items, label, open, disabled: disabledControl }: MenuState) =>
      h(UI.Menu, {
        open,
        items,
        selectedId: String(state.value ?? ''),
        onSelect: (id) => {
          draft.edit(row.key, id);
          setOpenMenu(null);
        },
        onClose: () => setOpenMenu(null),
        anchor: h(
          UI.Button,
          {
            variant: 'outline',
            size: 'sm',
            disabled: disabledControl,
            onClick: () => setOpenMenu(open ? null : row.key),
          },
          label,
        ),
      });

    const fieldShell = (row: SettingsRow, control: RenderNode, note?: RenderNode, stripPrefix = '') =>
      h(
        'div',
        { ...fieldProps(row), className: 'dshws-field-row' },
        h('div', { className: 'dshws-field-copy' }, titleRow(row, false, stripPrefix), note ?? null),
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
          hint: undefined,
          help: { label: t('fieldHelp', { name: label }), content: t(fieldHintKey(row.key)) },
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

    const menuField = (row: SettingsRow, stripPrefix = '') => {
      const state = draft.field(row.key);
      return fieldShell(
        row,
        selectMenu(row, state, {
          items: (row.options ?? []).map((option) => ({ id: option, label: t(optionLabelKey(option)) })),
          label: t(optionLabelKey(String(state.value ?? ''))),
          open: openMenu === row.key,
          disabled,
        }),
        undefined,
        stripPrefix,
      );
    };

    const switchField = (row: SettingsRow, stripPrefix = '') => {
      const state = draft.field(row.key);
      return fieldShell(
        row,
        h(UI.Switch, {
          checked: state.value === true,
          label: t(fieldLabelKey(row.key)),
          disabled,
          onChange: (next) => draft.edit(row.key, next),
        }),
        capabilityMissingKey(row.key)
          ? h(
              'span',
              { className: 'dshws-field-note dshws-field-warning', 'data-capability-missing-key': row.key },
              t('capabilityMissingKey'),
            )
          : null,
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
      if (row.control === 'menu') return menuField(row, stripPrefix);
      if (row.control === 'checkgroup') return checkGroupField(row, stripPrefix);
      return valueField(row, stripPrefix);
    };

    const primarySettings = () => {
      const cloud = draft.field('cloudFetchEnabled').value === true;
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
          { className: 'dshws-primary-field dshws-cloud-field', ...fieldProps(rowOf('cloudFetchEnabled')) },
          h(
            'div',
            { className: 'dshws-primary-copy' },
            titleRow(rowOf('cloudFetchEnabled')),
            h('p', { className: 'dshws-primary-note' }, cloud ? t('cloudFetchOn') : t('cloudFetchOff')),
          ),
          h(
            'div',
            { className: 'dshws-cloud-control' },
            h(UI.Switch, {
              checked: cloud,
              label: t(fieldLabelKey('cloudFetchEnabled')),
              disabled,
              onChange: (next) => draft.edit('cloudFetchEnabled', next),
            }),
          ),
        ),
      );
    };

    const backendStatus = (
      backend: BackendRow,
      targets: VerifyTarget[],
    ): { dot: 'idle' | 'warning' | 'done' | null; tone: string; text: string; key: string; srOnly?: boolean } => {
      const enabled = draft.field(backend.toggleKey).value === true;
      if (!enabled) return { dot: 'idle', tone: 'neutral', key: 'backendOff', text: t('backendOff') };
      if (backend.freeUnconfirmed === true) {
        return { dot: 'warning', tone: 'warning', key: 'backendFreeUnconfirmed', text: t('backendFreeUnconfirmed') };
      }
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
      if (backend.keyKind === 'none' || backend.freeAccess === 'none') {
        return { dot: null, tone: 'neutral', key: 'backendKeylessExact', text: t('backendKeylessExact'), srOnly: true };
      }
      if (backend.freeAccess === 'ip' || backend.keyKind === 'optional') {
        return { dot: null, tone: 'neutral', key: 'backendKeylessExact', text: t('backendKeylessExact'), srOnly: true };
      }
      return { dot: null, tone: 'neutral', key: 'backendEnabledUnverified', text: t('backendEnabledUnverified') };
    };

    const credentialBlock = (backend: BackendRow, referenceRow: SettingsRow | undefined) => {
      if (referenceRow === undefined) return null;
      const reference = referenceOf(backend, draft);
      const slots = slotCount(backend, reference, credentials, requestedSlots);
      const visibleSlots = slots;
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
        .slice(0, visibleSlots)
        .map((candidate, index) => {
          const slotConfigured = credentials[candidate]?.configured === true;
          const edit = draft.keyState(candidate);
          const stored = slotConfigured && !edit.clear;
          const slotLabel = t('keySlot', { n: index + 1 });
          const slotReading = slotQuotaReadings[`${backend.id}:${index}`];
          const slotPending = pendingActions[`${backend.id}:quota:${index}`] === true;
          const paygo = backend.id === 'tavily' && stored ? paygoSnapshots[paygoKey(index)] : undefined;
          const paygoReady = paygo !== undefined && paygo.ref === reference && paygo.slot === index + 1 && paygo.token !== '';
          const paygoDisabled =
            disabled ||
            edit.draft ||
            pendingActions[paygoActionKey(index)] === true ||
            !paygoReady ||
            draft.field('tavilyApiKeyEnv').draft ||
            draft.field('tavilyBaseURL').draft;
          return h(
            'div',
            {
              key: candidate,
              className: backend.id === 'tavily' ? 'dshws-key-slot dshws-key-slot-tavily' : 'dshws-key-slot',
              'data-secret': `${backend.id}:${index + 1}`,
            },
            stored
              ? h('span', { className: 'dshws-key-saved' }, t('keySlotConfigured', { label: slotLabel }))
              : h(UI.SettingsSecretField, {
                  id: `dsh-reach-${backend.id}-key-${index + 1}`,
                  label: slotLabel,
                  hint: edit.invalid ? t('oneKeyPerBox') : t('keyHint'),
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
                  variant: 'ghost',
                  size: 'sm',
                  disabled,
                  onClick: () => {
                    if (edit.clear) return draft.keyDrop(candidate);
                    if (slotConfigured) return draft.keyClear(candidate);
                    draft.keyEdit(candidate, '');
                    setRequestedSlots((current) => ({ ...current, [backend.id]: Math.max(1, visibleSlots - 1) }));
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
                      variant: 'ghost',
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
            backend.id === 'tavily' && stored
              ? h(
                  'div',
                  { className: 'dshws-primary-field dshws-paygo-slot', 'data-paygo-slot': `${backend.id}:${index}` },
                  h(
                    'div',
                    { className: 'dshws-primary-copy' },
                    h('span', { className: 'dshws-field-label' }, t('tavilyPaygoOff')),
                    h('p', { className: 'dshws-primary-note' }, t('tavilyPaygoOffHint')),
                  ),
                  h(
                    'div',
                    { className: 'dshws-primary-mode' },
                    h(UI.Switch, {
                      checked: paygo?.confirmed === true && !paygoDisabled,
                      label: t('tavilyPaygoOff'),
                      disabled: paygoDisabled,
                      'aria-busy': pendingActions[paygoActionKey(index)] === true,
                      onChange: (next: boolean) => {
                        observePaygo(index, togglePaygo(index, next));
                      },
                    }),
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
        backend.needsKey ? h('p', { className: 'dshws-service-hint', 'data-slot-quota-note': 'true' }, t('quotaSharedNote')) : null,
        h(
          'div',
          { className: 'dshws-key-actions' },
          credentialReferenceKind(reference) !== 'valid' || slots >= MAX_KEY_REFS
            ? null
            : h(
                UI.Button,
                {
                  variant: 'ghost',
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
                  variant: 'ghost',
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
      const enabled = draft.field(backend.toggleKey).value === true;
      const targetNodes = targets.map((target) => {
        const pending = pendingActions[target.key] === true;
        const reading = verifyReadings[target.key];
        const available = enabled && (target.enabledKey === undefined || draft.field(target.enabledKey).value === true);
        const cloudBlocked = target.capability === 'fetch' && backend.id !== 'http' && draft.field('cloudFetchEnabled').value !== true;
        let hint = reading?.text ?? '';
        if (backend.freeUnconfirmed === true) hint = t('backendFreeUnconfirmed');
        else if (pending) hint = '';
        else if (!available) hint = t('capabilityOff');
        else if (cloudBlocked) hint = t('cloudBlocked');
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
              disabled:
                disabled || backend.freeUnconfirmed === true || unsaved || !available || cloudBlocked || !credentialReady || pending,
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

    const backendView = (backend: BackendRow) => {
      const rowsOfBackend = SETTINGS_UI.filter((row) => row.group === `backend:${backend.id}`);
      const referenceRow = backend.refKey === null ? undefined : rowOf(backend.refKey);
      const reference = referenceOf(backend, draft);
      const enabled = draft.field(backend.toggleKey).value === true;
      const targets = verifyTargetsOf(backend);
      const advanced = advancedOpen[backend.id] === true;
      const mainRows = rowsOfBackend.filter((row) => row.level === 'common' && row.key !== backend.toggleKey && row.key !== backend.refKey);
      const advancedRows = rowsOfBackend.filter((row) => row.level === 'advanced' && row.key !== referenceRow?.key);
      const mainCredentials = backend.freeAccess === undefined && backend.keyKind === 'required';
      const status = backendStatus(backend, targets);
      const unsaved =
        rowsOfBackend.some((row) => draft.field(row.key).draft) ||
        (reference !== '' && keyRefsFor(reference).some((ref) => draft.keyState(ref).draft)) ||
        (backend.id !== 'http' && draft.field('cloudFetchEnabled').draft);
      const message = messages[backend.id];
      const advancedId = `dsh-reach-service-${backend.id}-advanced`;
      const detailId = `dsh-reach-service-${backend.id}-detail`;
      const statusId = `dsh-reach-${backend.id}-status`;
      return {
        referenceRow,
        reference,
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
      const freeUnconfirmed = backend.freeUnconfirmed === true;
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
          h('span', {
            className: 'dshws-backend-logo',
            'aria-hidden': 'true',
            dangerouslySetInnerHTML: { __html: backend.logo },
          }),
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
          checked: freeUnconfirmed ? false : view.enabled,
          label: t('enableBackend', { name: t(backend.labelKey) }),
          disabled: disabled || freeUnconfirmed,
          describedBy: view.statusId,
          onChange: (next) => {
            if (backend.freeUnconfirmed !== true) draft.edit(backend.toggleKey, next);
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
            ? t('capabilityMissingKey')
            : view.status.text;
      const keylessLabel = backend.id === 'tavily' || backend.id === 'keenable' ? t('backendKeylessSupported') : view.status.text;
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
          h('span', {
            className: 'dshws-backend-logo dshws-detail-logo',
            'aria-hidden': 'true',
            dangerouslySetInnerHTML: { __html: backend.logo },
          }),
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
        backend.freeAccess === 'ip' ? h('p', { className: 'dshws-service-hint' }, t('backendIpLimitedHint')) : null,
        backend.freeUnconfirmed === true ? h('p', { className: 'dshws-service-hint' }, t(fieldHintKey(backend.toggleKey))) : null,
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
                h('span', {}, t('serviceAdvanced')),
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

    const serviceOrder = ['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'http'];
    const services = () => {
      const ordered = serviceOrder
        .map((id) => BACKENDS.find((backend) => backend.id === id))
        .filter((backend): backend is BackendRow => backend !== undefined);
      const enabledCount = ordered.filter(
        (backend) => backend.freeUnconfirmed !== true && draft.field(backend.toggleKey).value === true,
      ).length;
      const selected =
        ordered.find((backend) => backend.id === selectedId) ??
        ordered.find((backend) => backend.freeUnconfirmed !== true && draft.field(backend.toggleKey).value === true) ??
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
        ordered.length === 0
          ? h('p', { className: 'dshws-empty-state' }, t('servicesEmpty'))
          : h(
              'div',
              { className: 'dshws-workspace', 'data-service-workspace': 'true', 'data-drill': drill ? 'true' : 'false' },
              h(
                'div',
                { className: 'dshws-service-list', 'data-service-list': 'true', role: 'group', 'aria-label': t('servicesTitle') },
                ...ordered.map((backend) => serviceRow(backend, selected !== undefined && backend.id === selected.id)),
              ),
              selected === undefined ? null : serviceDetail(selected),
            ),
      );
    };

    const advancedSettings = () => {
      const open = advancedOpen.global === true;
      const tabs = CARDS.filter((card) => card.id !== 'backends');
      const active = tabs.find((card) => card.id === advancedTab) ?? tabs[0];
      const parameters =
        active === undefined
          ? []
          : SETTINGS_UI.filter(
              (row) => row.card === active.id && row.group === null && row.level === 'common' && !QUICK_FIELDS.has(row.key),
            );
      const groups =
        active === undefined
          ? []
          : [
              ...new Set(
                SETTINGS_UI.filter((row) => row.card === active.id && row.group !== null && !row.group.startsWith('backend:')).map(
                  (row) => row.group!,
                ),
              ),
            ];
      const errorTabs = tabs.filter(
        (card) => card.id !== active?.id && SETTINGS_UI.some((row) => row.card === card.id && draft.field(row.key).invalid),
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
                value: active?.id ?? '',
                options: tabs.map((card) => ({ value: card.id, label: t(card.titleKey) })),
                onChange: (value) => setAdvancedTab(String(value)),
                label: t('globalAdvanced'),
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
            active === undefined
              ? null
              : h(
                  'div',
                  {
                    id: `dsh-reach-advanced-panel-${active.id}`,
                    className: 'dshws-advanced-panel',
                    'data-card': active.id,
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

    const snapshot = draft.snapshot();
    if (snapshot.status === 'loading') {
      return h(
        'section',
        { 'data-page': 'settings', className: 'dshws-page', 'aria-busy': true },
        h('p', { className: 'dshws-page-note', role: 'status' }, t('loading')),
      );
    }
    if (snapshot.status === 'unavailable') {
      return h(
        'section',
        { 'data-page': 'settings', className: 'dshws-page' },
        h('p', { className: 'dshws-page-note', role: 'status' }, t('unavailable')),
      );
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
      { 'data-page': 'settings', className: 'dshws-page' },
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
