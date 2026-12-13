import { MAX_KEY_REFS } from '../settings.ts';
import { BACKENDS, CAPABILITY_CREDENTIALS, CARDS, SETTINGS_UI, rowOf } from './catalog.ts';
import type { BackendRow, CardRow, SettingsRow } from './catalog.ts';
import { readCredentialStatus, applyKeyPlan, createDraft, referenceOf, slotCount } from './draft.ts';
import { isOk, keyRefsFor, safeCall, VERIFY_REASON_KEYS } from './draft.ts';
import type { CredentialStatus, DraftField } from './draft.ts';
import { failureClassKey, fieldHintKey, fieldLabelKey, groupTitleKey, optionLabelKey } from './locale.ts';
import { quotaText, hostPost, humanizeVerifyError } from './probe.ts';
import type { HostPrimitives, HostReact, LocaleText, PluginCtx, RenderNode } from './host.ts';

const SETTINGS_NS = 'web-search-router';
const QUICK_FIELDS = new Set(['searchMode', 'cloudFetchEnabled']);

type MenuState = { items: Array<{ id: string; label: string }>; label: string; open: boolean; disabled?: boolean };

type ActionToken = { key: string; seq: number };

type ActionReading = { text: string; error: boolean };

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
    const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
    const [advancedOpen, setAdvancedOpen] = React.useState<Record<string, boolean>>({});
    const [openGroups, setOpenGroups] = React.useState<Record<string, boolean>>({});
    const [openMenu, setOpenMenu] = React.useState<string | null>(null);
    const [messages, setMessages] = React.useState<Record<string, ActionReading>>({});
    const [verifyReadings, setVerifyReadings] = React.useState<Record<string, ActionReading>>({});
    const [quotaReadings, setQuotaReadings] = React.useState<Record<string, ActionReading>>({});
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
      clearActions([...targetKeys, ...(backend.quota === true ? [`${backend.id}:quota`] : [])]);
      setVerifyReadings((current) => {
        if (!targetKeys.some((key) => key in current)) return current;
        return Object.fromEntries(Object.entries(current).filter(([key]) => !targetKeys.includes(key)));
      });
      if (backend.quota !== true) return;
      setQuotaReadings((current) => {
        if (!(backend.id in current)) return current;
        return Object.fromEntries(Object.entries(current).filter(([key]) => key !== backend.id));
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
      setQuotaReadings({});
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

    const readQuota = async (backend: BackendRow) => {
      const key = `${backend.id}:quota`;
      const token = beginAction(key);
      try {
        const text = await quotaText(backend.id, t);
        if (!actionCurrent(token)) return;
        setQuotaReadings((current) => ({ ...current, [backend.id]: { text, error: false } }));
      } catch (error) {
        if (!actionCurrent(token)) return;
        const reason = error instanceof Error ? error.message : '';
        setQuotaReadings((current) => ({
          ...current,
          [backend.id]: { text: reason ? t('quotaFailed', { reason }) : t('quotaUnknown'), error: true },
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
      saveLock.active = true;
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
        for (const write of plan.writes) {
          draft.keyDrop(write.ref);
          noteKey(owners, write.ref, 'savedKey', false);
        }
        await readCredentials();
      } finally {
        saveLock.active = false;
      }
    };

    const disabled = readOnly || draft.shell().saving;

    const backendConfigured = (backend: BackendRow) => {
      const reference = referenceOf(backend, draft);
      return reference !== '' && credentials[reference]?.configured === true;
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
          portal: true,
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

    const titleRow = (row: SettingsRow, asLabel = false) =>
      h(
        'div',
        { className: 'dshws-field-title' },
        h(
          asLabel ? 'label' : 'span',
          { className: 'dshws-field-label', ...(asLabel ? { htmlFor: `dsh-reach-${row.key}` } : {}) },
          t(fieldLabelKey(row.key)),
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

    const fieldShell = (row: SettingsRow, control: RenderNode, note?: RenderNode) =>
      h(
        'div',
        { ...fieldProps(row), className: 'dshws-field-row' },
        h('div', { className: 'dshws-field-copy' }, titleRow(row), note ?? null),
        h('div', { className: 'dshws-field-control' }, control),
      );

    const valueField = (row: SettingsRow) =>
      h(
        'div',
        { ...fieldProps(row), className: 'dshws-value-field' },
        titleRow(row, true),
        h(UI.SettingsValueField, {
          id: `dsh-reach-${row.key}`,
          label: t(fieldLabelKey(row.key)),
          hint: undefined,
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

    const menuField = (row: SettingsRow) => {
      const state = draft.field(row.key);
      return fieldShell(
        row,
        selectMenu(row, state, {
          items: (row.options ?? []).map((option) => ({ id: option, label: t(optionLabelKey(option)) })),
          label: t(optionLabelKey(String(state.value ?? ''))),
          open: openMenu === row.key,
          disabled,
        }),
      );
    };

    const switchField = (row: SettingsRow) => {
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
      );
    };

    const checkGroupField = (row: SettingsRow) => {
      const state = draft.field(row.key);
      const selected = new Set(Array.isArray(state.value) ? state.value : []);
      const options = row.options ?? [];
      return h(
        'div',
        { ...fieldProps(row), className: 'dshws-field-stack' },
        titleRow(row),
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

    const fieldNode = (row: SettingsRow) => {
      if (row.control === 'switch') return switchField(row);
      if (row.control === 'menu') return menuField(row);
      if (row.control === 'checkgroup') return checkGroupField(row);
      return valueField(row);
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
        { className: 'dshws-primary', 'data-card': 'quick', 'aria-label': t('quickTitle') },
        h(
          'div',
          { className: 'dshws-primary-field', ...fieldProps(rowOf('searchMode')) },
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
    ): { dot: 'idle' | 'warning' | 'done' | null; tone: string; text: string; srOnly?: boolean } => {
      const enabled = draft.field(backend.toggleKey).value === true;
      if (!enabled) return { dot: 'idle', tone: 'neutral', text: t('backendOff') };
      if (backend.freeUnconfirmed === true) return { dot: 'warning', tone: 'warning', text: t('backendFreeUnconfirmed') };
      const readings = targets.map((target) => verifyReadings[target.key]).filter((entry) => entry !== undefined);
      const failed = readings.filter((entry) => entry.error).length;
      if (failed > 0) return { dot: 'warning', tone: 'warning', text: t('backendProbeFailedCount', { count: failed }) };
      if (targets.length > 0 && readings.length === targets.length) {
        return { dot: 'done', tone: 'success', text: t('backendProbesPassed') };
      }
      const verified = targets.filter((target) => verifyReadings[target.key]?.error === false);
      if (verified.length > 0) {
        const search = verified.some((target) => target.capability === 'search');
        const fetch = verified.some((target) => target.capability === 'fetch');
        return {
          dot: 'done',
          tone: 'success',
          text: search && !fetch ? t('backendVerified') : fetch && !search ? t('backendFetchVerified') : t('backendProbesPassed'),
        };
      }
      const reference = referenceOf(backend, draft);
      if (backend.keyKind === 'required' && (credentialsRead !== true || credentialsError)) {
        return { dot: null, tone: 'neutral', text: t('backendCredentialUnknown') };
      }
      if (backend.keyKind === 'required' && (reference === '' || !backendConfigured(backend))) {
        return { dot: 'warning', tone: 'warning', text: t('backendPending') };
      }
      if (backend.keyKind === 'none' || backend.freeAccess === 'none') {
        return { dot: null, tone: 'neutral', text: t('backendKeylessExact'), srOnly: true };
      }
      if (backend.freeAccess === 'ip' || backend.keyKind === 'optional') {
        return { dot: null, tone: 'neutral', text: t('backendKeylessExact'), srOnly: true };
      }
      return { dot: null, tone: 'neutral', text: t('backendEnabledUnverified') };
    };

    const credentialBlock = (backend: BackendRow, referenceRow: SettingsRow | undefined) => {
      if (referenceRow === undefined) return null;
      const reference = referenceOf(backend, draft);
      const slots = slotCount(backend, reference, credentials, requestedSlots);
      const visibleSlots = backend.id === 'zhihu' ? Math.min(slots, 1) : slots;
      const configured = backendConfigured(backend);
      const unknown = backend.keyKind === 'required' && (credentialsRead !== true || credentialsError);
      const stateText =
        reference === ''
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
          );
        });
      return h(
        'div',
        { className: 'dshws-credential-block', 'data-key-block': backend.id },
        h('div', { className: 'dshws-credential-state' }, h('span', {}, stateText)),
        ...slotNodes,
        h(
          'div',
          { className: 'dshws-key-actions' },
          slots >= MAX_KEY_REFS || backend.id === 'zhihu' || reference === ''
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
        let hint = reading?.text ?? t('probeNotRun');
        if (backend.freeUnconfirmed === true) hint = t('backendFreeUnconfirmed');
        else if (pending) hint = '';
        else if (!available) hint = t('capabilityOff');
        else if (cloudBlocked) hint = t('cloudBlocked');
        else if (unsaved) hint = t('saveBeforeProbe');
        else if (!credentialReady) hint = t('backendPending');
        return h(
          'div',
          { key: target.key, className: 'dshws-action', 'data-probe': target.key },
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
      const quotaPending = pendingActions[`${backend.id}:quota`] === true;
      const quota = quotaReadings[backend.id];
      const quotaReady = backend.quotaNeedsKey === true ? reference !== '' && configured : credentialReady;
      return h(
        'div',
        { className: 'dshws-actions', 'data-backend-actions': backend.id, role: 'group', 'aria-label': t(backend.labelKey) },
        ...targetNodes,
        backend.quota === true && backend.freeUnconfirmed !== true
          ? h(
              'div',
              { className: 'dshws-action' },
              h(
                UI.Button,
                {
                  variant: 'ghost',
                  size: 'sm',
                  disabled: disabled || !enabled || unsaved || quotaPending || !quotaReady,
                  'aria-busy': quotaPending,
                  onClick: () => void readQuota(backend),
                },
                quotaPending ? t('quotaLoading') : t('quotaRefresh'),
              ),
              h(
                'span',
                {
                  className: quota?.error === true ? 'dshws-action-status dshws-action-error' : 'dshws-action-status',
                  role: 'status',
                  'aria-live': 'polite',
                },
                quotaPending ? '' : (quota?.text ?? t('quotaNotRead')),
              ),
            )
          : null,
      );
    };

    const backendRow = (backend: BackendRow) => {
      const rowsOfBackend = SETTINGS_UI.filter((row) => row.group === `backend:${backend.id}`);
      const referenceRow = backend.refKey === null ? undefined : rowOf(backend.refKey);
      const reference = referenceOf(backend, draft);
      const enabled = draft.field(backend.toggleKey).value === true;
      const targets = verifyTargetsOf(backend);
      const open = expanded[backend.id] === true;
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
      const bodyId = `dsh-reach-service-${backend.id}`;
      const advancedId = `${bodyId}-advanced`;
      const hasSearch = targets.some((target) => target.capability === 'search');
      const hasFetch = targets.some((target) => target.capability === 'fetch');
      const capabilityText =
        backend.freeUnconfirmed === true
          ? t('capabilityFreeUnconfirmed')
          : hasSearch && hasFetch
            ? t('capabilitySearchFetch')
            : hasFetch
              ? t('capabilityFetchOnly')
              : t('capabilitySearchOnly');
      const statusId = `dsh-reach-${backend.id}-status`;
      const toggleOpen = () => setExpanded((current) => (current[backend.id] === true ? {} : { [backend.id]: true }));
      return h(
        'div',
        {
          key: backend.id,
          className: 'dshws-service',
          'data-backend': backend.id,
          'data-key-tier': backend.keyKind,
          'data-open': open ? 'true' : 'false',
        },
        h(
          'div',
          { className: 'dshws-service-row', ...fieldProps(rowOf(backend.toggleKey)) },
          h(
            'button',
            {
              type: 'button',
              className: 'dshws-service-identity dshws-backend-disclosure',
              'data-expand-on-row': 'true',
              'data-disclosure-toggle': true,
              'aria-expanded': open,
              'aria-controls': bodyId,
              onClick: toggleOpen,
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
              h('span', { className: 'dshws-service-capability' }, capabilityText),
            ),
          ),
          h(
            'span',
            {
              id: statusId,
              className: status.srOnly === true ? 'dshws-status dshws-sr-only' : `dshws-status dshws-status-${status.tone}`,
              role: 'status',
              'aria-live': 'polite',
            },
            status.dot === null ? null : h(UI.StateDot, { state: status.dot, size: 8 }),
            status.text,
          ),
          h(
            'div',
            { className: 'dshws-service-controls' },
            h(UI.Switch, {
              checked: backend.freeUnconfirmed === true ? false : enabled,
              label: t('enableBackend', { name: t(backend.labelKey) }),
              disabled: disabled || backend.freeUnconfirmed === true,
              describedBy: statusId,
              onChange: (next) => {
                if (backend.freeUnconfirmed !== true) draft.edit(backend.toggleKey, next);
              },
            }),
            h(
              'button',
              {
                type: 'button',
                className: 'dshws-disclosure-button',
                'aria-label': open ? t('collapseGroup', { name: t(backend.labelKey) }) : t('expandGroup', { name: t(backend.labelKey) }),
                'aria-expanded': open,
                'aria-controls': bodyId,
                onClick: toggleOpen,
              },
              h(UI.IconChevronDownOutlineRegular, { size: 14, className: 'dshws-chevron' }),
            ),
          ),
        ),
        h(
          'div',
          {
            id: bodyId,
            className: 'dshws-service-body',
            'data-backend-body': backend.id,
            'data-open': open ? 'true' : 'false',
            'aria-hidden': open ? undefined : true,
            inert: open ? undefined : true,
          },
          h(
            'div',
            { className: 'dshws-service-body-inner' },
            h('p', { className: 'dshws-service-description' }, t(backend.descKey)),
            backend.freeAccess === 'ip' ? h('p', { className: 'dshws-service-hint' }, t('backendKeylessTrialHint')) : null,
            backend.freeAccess === 'none' || backend.keyKind === 'none'
              ? h('p', { className: 'dshws-service-hint' }, t('backendKeylessTrialHint'))
              : null,
            backend.freeUnconfirmed === true ? h('p', { className: 'dshws-service-hint' }, t(fieldHintKey(backend.toggleKey))) : null,
            !enabled ? h('p', { className: 'dshws-service-hint' }, t('backendDisabledHint')) : null,
            ...mainRows.map(fieldNode),
            mainCredentials ? credentialBlock(backend, referenceRow) : null,
            backendActions(backend, targets, unsaved),
            advancedRows.length === 0 && (!referenceRow || mainCredentials)
              ? null
              : h(
                  'div',
                  {
                    className: open ? 'dshws-service-advanced' : 'dshws-service-advanced-hidden',
                    'data-service-advanced': backend.id,
                  },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshws-subtle-toggle',
                      'aria-expanded': advanced,
                      'aria-controls': advancedId,
                      onClick: () => setAdvancedOpen((current) => ({ ...current, [backend.id]: current[backend.id] !== true })),
                    },
                    h('span', {}, t('advanced')),
                    h(UI.IconChevronDownOutlineRegular, { size: 14, className: 'dshws-chevron' }),
                  ),
                  h(
                    'div',
                    {
                      id: advancedId,
                      className: 'dshws-subgroup',
                      'data-open': advanced ? 'true' : 'false',
                      'aria-hidden': advanced ? undefined : true,
                      inert: advanced ? undefined : true,
                    },
                    h(
                      'div',
                      { className: 'dshws-subgroup-inner' },
                      referenceRow === undefined ? null : fieldNode(referenceRow),
                      ...advancedRows.map(fieldNode),
                      !mainCredentials && referenceRow !== undefined ? credentialBlock(backend, referenceRow) : null,
                    ),
                  ),
                ),
            message === undefined
              ? null
              : h(
                  'p',
                  {
                    role: 'status',
                    'aria-live': 'polite',
                    className: message.error ? 'dshws-message dshws-message-error' : 'dshws-message',
                    'data-message': backend.id,
                  },
                  message.text,
                ),
          ),
        ),
      );
    };

    const serviceOrder = ['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'crawl4ai', 'zhihu', 'http'];
    const services = () =>
      h(
        'section',
        { className: 'dshws-services', 'data-card': 'backends' },
        h('h2', { className: 'dshws-section-title' }, t('cardBackends')),
        BACKENDS.length === 0
          ? h('p', { className: 'dshws-empty-state' }, t('servicesEmpty'))
          : h(
              'div',
              { className: 'dshws-service-list' },
              ...serviceOrder
                .map((id) => BACKENDS.find((backend) => backend.id === id))
                .filter((backend): backend is BackendRow => backend !== undefined)
                .map(backendRow),
            ),
      );

    const groupNode = (card: CardRow, group: string) => {
      const rowsInGroup = SETTINGS_UI.filter((row) => row.card === card.id && row.group === group);
      const open = openGroups[`${card.id}:${group}`] === true;
      const bodyId = `dsh-reach-${card.id}-${group}`;
      return h(
        'div',
        { key: group, className: 'dshws-nested-group', 'data-group': group },
        h(
          'button',
          {
            type: 'button',
            className: 'dshws-nested-toggle',
            'aria-expanded': open,
            'aria-controls': bodyId,
            onClick: () => setOpenGroups((current) => ({ ...current, [`${card.id}:${group}`]: current[`${card.id}:${group}`] !== true })),
          },
          h('span', {}, t(groupTitleKey(group))),
          h(UI.IconChevronDownOutlineRegular, { size: 14, className: 'dshws-chevron' }),
        ),
        h(
          'div',
          {
            id: bodyId,
            className: 'dshws-nested-body',
            'data-open': open ? 'true' : 'false',
            'aria-hidden': open ? undefined : true,
            inert: open ? undefined : true,
          },
          h('div', { className: 'dshws-nested-inner' }, ...rowsInGroup.map(fieldNode)),
        ),
      );
    };

    const cardPanel = (card: CardRow) => {
      const open = openGroups[card.id] === true;
      const bodyId = `dsh-reach-advanced-${card.id}`;
      const parameters = SETTINGS_UI.filter(
        (row) => row.card === card.id && row.group === null && row.level === 'common' && !QUICK_FIELDS.has(row.key),
      );
      const groups = [
        ...new Set(
          SETTINGS_UI.filter((row) => row.card === card.id && row.group !== null && !row.group.startsWith('backend:')).map(
            (row) => row.group!,
          ),
        ),
      ];
      return h(
        'section',
        { key: card.id, className: 'dshws-advanced-card', 'data-card': card.id },
        h(
          'button',
          {
            type: 'button',
            className: 'dshws-fold-toggle',
            'aria-expanded': open,
            'aria-controls': bodyId,
            onClick: () => setOpenGroups((current) => ({ ...current, [card.id]: current[card.id] !== true })),
          },
          h('span', { className: 'dshws-advanced-card-title' }, t(card.titleKey)),
          h(UI.IconChevronDownOutlineRegular, { size: 14, className: 'dshws-chevron' }),
        ),
        h(
          'div',
          {
            id: bodyId,
            className: 'dshws-advanced-card-body',
            'data-open': open ? 'true' : 'false',
            'aria-hidden': open ? undefined : true,
            inert: open ? undefined : true,
          },
          h(
            'div',
            { className: 'dshws-advanced-card-inner' },
            ...parameters.map(fieldNode),
            ...groups.map((group) => groupNode(card, group)),
          ),
        ),
      );
    };

    const advancedSettings = () => {
      const open = advancedOpen.global === true;
      return h(
        'section',
        { className: 'dshws-advanced' },
        h(
          'button',
          {
            type: 'button',
            className: 'dshws-global-advanced-toggle',
            'aria-expanded': open,
            'aria-controls': 'dsh-reach-advanced',
            onClick: () => setAdvancedOpen((current) => ({ ...current, global: current.global !== true })),
          },
          h('span', {}, t('advanced')),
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
          h('div', { className: 'dshws-global-advanced-inner' }, ...CARDS.filter((card) => card.id !== 'backends').map(cardPanel)),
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
        state: { ...shell, failed: false, saving: shell.saving },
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
          services(),
          advancedSettings(),
        ].filter((node) => node !== null),
      }),
    );
  }

  return SettingsPage;
}
