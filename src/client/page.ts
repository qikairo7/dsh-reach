import { MAX_KEY_REFS } from '../settings.ts';
import { BACKENDS, CAPABILITY_CREDENTIALS, CARDS, PRESETS, SETTINGS_UI, rowOf } from './catalog.ts';
import type { BackendRow, CardRow, PresetRow, SettingsRow } from './catalog.ts';
import { applyKeyPlan, createDraft, referenceOf, slotCount, userSetSwitch } from './draft.ts';
import { isOk, keyRefsFor, MODEL_KIND, safeCall, serverReason, VERIFY_REASON_KEYS } from './draft.ts';
import type { CredentialStatus, DraftField } from './draft.ts';
import { failureClassKey, fieldHintKey, fieldLabelKey, groupTitleKey, optionLabelKey } from './locale.ts';
import { hostPost, humanizeVerifyError } from './probe.ts';
import type { HostPrimitives, HostReact, LocaleText, PluginCtx, RenderNode } from './host.ts';

const SETTINGS_NS = 'web-search-router';

type MenuState = { items: Array<{ id: string; label: string }>; label: string; open: boolean; disabled?: boolean };

type SettingsPageDeps = { React: HostReact; h: HostReact['createElement']; UI: HostPrimitives };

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
    const [extraSlots, setExtraSlots] = React.useState<Record<string, number>>({});
    const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
    const [advancedOpen, setAdvancedOpen] = React.useState<Record<string, boolean>>({});
    const [openGroups, setOpenGroups] = React.useState<Record<string, boolean>>({});
    const [openMenu, setOpenMenu] = React.useState<string | null>(null);
    const [messages, setMessages] = React.useState<Record<string, { text: string; error: boolean }>>({});
    const [verifyPassed, setVerifyPassed] = React.useState<Record<string, boolean>>({});
    const [verifyFailed, setVerifyFailed] = React.useState<Record<string, boolean>>({});
    const [quotas, setQuotas] = React.useState<Record<string, string>>({});
    const [models, setModels] = React.useState<Record<string, string[]>>({ embedding: [] });
    const [modelMessage, setModelMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const bump = () => setVersion((value) => value + 1);
    const note = (id: string, text: string, error = false) => setMessages((current) => ({ ...current, [id]: { text, error } }));

    const readCredentialStatus = async () => {
      const refs = BACKENDS.flatMap((backend) => {
        const reference = referenceOf(backend, draft);
        return reference === '' ? [] : keyRefsFor(reference);
      });
      const status: CredentialStatus = {};
      let failed = false;
      for (let i = 0; i < refs.length; i += 60) {
        const batch = refs.slice(i, i + 60);
        const batchResult = await safeCall(() => ctx.remote.credentials.describe(batch));
        if (isOk(batchResult)) Object.assign(status, batchResult.value ?? {});
        else failed = true;
      }
      return { status, failed };
    };

    const readCredentials = React.useCallback(async () => {
      const { status, failed } = await readCredentialStatus();
      if (!failed) draft.recordCredentialBaseline(status);
      setCredentials(status);
      setCredentialsError(failed);
      setCredentialsRead(true);
    }, [ctx, draft]);

    const referenceSignature = BACKENDS.map((backend) => referenceOf(backend, draft)).join('|');

    React.useEffect(() => {
      const offDraft = draft.subscribe(bump);
      const offScope = scope.subscribe(bump);
      return () => {
        offDraft();
        offScope();
      };
    }, [draft, scope]);

    React.useEffect(() => {
      if (draft.snapshot().status !== 'ready') return;
      void readCredentials();
    }, [referenceSignature, readCredentials]);

    const readOnly = draft.snapshot().writable !== true;

    const probeIdOf = (backend: BackendRow) =>
      backend.id === 'zhihu' && draft.field('zhihuSearchMode').stored === 'site' ? 'zhihu-site' : backend.id;

    const probeCapabilityOf = (backend: BackendRow) => backend.capability ?? 'search';

    const verify = async (backend: BackendRow) => {
      setBusy(true);
      note(backend.id, t('verifying'));
      try {
        const capability = probeCapabilityOf(backend);
        const response = await hostPost('/dsh-reach/health', { providerId: probeIdOf(backend), capability });
        const data = await response.json();
        if (data?.ok === true) {
          setVerifyPassed((current) => ({ ...current, [backend.id]: true }));
          setVerifyFailed((current) => ({ ...current, [backend.id]: false }));
          const ms = data.latencyMs === undefined ? '—' : data.latencyMs;
          const slot = Number.isSafeInteger(data.keySlot) && data.keySlot > 0 ? data.keySlot : undefined;
          if (capability === 'fetch') {
            const status = data.statusCode === undefined ? '—' : data.statusCode;
            note(backend.id, slot === undefined ? t('verifyFetchOk', { ms, status }) : t('verifyFetchOkSlot', { ms, status, slot }));
          } else {
            const count = data.count === undefined ? 0 : data.count;
            note(backend.id, slot === undefined ? t('verifyOk', { ms, count }) : t('verifyOkSlot', { ms, count, slot }));
          }
        } else {
          const detail = humanizeVerifyError(data);
          const reason = detail.key === undefined || !VERIFY_REASON_KEYS.includes(detail.key) ? detail.text : t(detail.key, detail.params);
          setVerifyPassed((current) => ({ ...current, [backend.id]: false }));
          setVerifyFailed((current) => ({ ...current, [backend.id]: true }));
          note(backend.id, reason ? t('verifyFailed', { reason }) : t('verifyFailedNoDetail'), true);
        }
      } catch {
        note(backend.id, t('verifyFailedNoDetail'), true);
      } finally {
        setBusy(false);
      }
    };

    const readQuota = async (backend: BackendRow) => {
      setBusy(true);
      try {
        const response = await hostPost('/dsh-reach/quotas', { providerIds: [backend.id] });
        const data = await response.json();
        if (data?.ok !== true) {
          const reason = serverReason(data);
          note(backend.id, reason ? t('quotaFailed', { reason }) : t('quotaFailedNoDetail'), true);
          return;
        }
        const entry = data.providers?.[backend.id];
        const text = entry?.ok === true && entry.remaining !== undefined ? String(entry.remaining) : t('quotaUnsupported');
        setQuotas((current) => ({ ...current, [backend.id]: text }));
      } catch (error) {
        const reason = error instanceof Error ? error.message : '';
        note(backend.id, reason ? t('quotaFailed', { reason }) : t('quotaFailedNoDetail'), true);
      } finally {
        setBusy(false);
      }
    };

    const loadModels = async () => {
      setBusy(true);
      setModelMessage(t('modelsLoading'));
      try {
        const response = await hostPost('/dsh-reach/models', { kind: 'embedding' });
        const data = await response.json();
        if (data?.ok !== true) {
          const reason = serverReason(data);
          setModelMessage(reason ? t('modelsFailed', { reason }) : t('modelsFailedNoDetail'));
          return;
        }
        const embedding = Array.isArray(data.models) ? data.models : [];
        setModels({ embedding });
        setModelMessage(t('modelsLoaded', { count: embedding.length }));
      } catch (error) {
        const reason = error instanceof Error ? error.message : '';
        setModelMessage(reason ? t('modelsFailed', { reason }) : t('modelsFailedNoDetail'));
      } finally {
        setBusy(false);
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
        const next: Record<string, { text: string; error: boolean }> = {};
        for (const [id, entry] of Object.entries(current)) if (!stale.has(entry.text)) next[id] = entry;
        return next;
      });

    const savePage = async () => {
      const owners = credentialOwners();
      setKeyConflict(null);
      const report = await draft.save();
      if (report !== 'saved' && report !== 'clean') return;
      const plan = draft.keyPlan();
      if (plan.clears.length === 0 && plan.writes.length === 0) return;
      const current = await readCredentialStatus();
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
      setBusy(true);
      const written = await applyKeyPlan(
        plan.writes,
        (ref, value) => safeCall(() => ctx.remote.credentials.set(ref, value)),
        (ref) => draft.setCredentialBaseline(ref, true),
      );
      setBusy(false);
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
    };

    const disabled = readOnly || busy;

    const backendConfigured = (backend: BackendRow) => {
      const reference = referenceOf(backend, draft);
      return reference !== '' && credentials[reference]?.configured === true;
    };

    const activePreset = () =>
      PRESETS.find((preset) => Object.entries(preset.values).every(([key, value]) => draft.field(key).value === value)) ?? null;

    const switchTouched = (key: string) => draft.field(key).draft || userSetSwitch(draft, key);

    const presetTouched = () => Object.keys(PRESETS[0].values).some((key) => switchTouched(key));

    const presetsChosen = () => activePreset() !== null || presetTouched();

    const applyPreset = (preset: PresetRow) => {
      for (const [key, value] of Object.entries(preset.values)) {
        if (draft.field(key).value !== value) draft.edit(key, value);
      }
    };

    const keysPending = () => {
      if (!presetsChosen()) return 0;
      return BACKENDS.filter(
        (backend) => backend.keyKind === 'required' && draft.field(backend.toggleKey).value === true && !backendConfigured(backend),
      ).length;
    };

    const keysPhrase = () => {
      const keys = keysPending();
      if (keys === 0) return t('presetKeysNone');
      return keys === 1 ? t('presetKeysOne') : t('presetKeysMany', { count: keys });
    };

    const presetBand = () => {
      const active = activePreset();
      const enabled = BACKENDS.filter((backend) => draft.field(backend.toggleKey).value === true).length;
      return h(
        'section',
        { key: 'preset', className: 'dshws-card', 'data-card': 'preset' },
        h('h3', { className: 'dshws-card-title' }, t('presetTitle')),
        h(
          'div',
          { className: 'dshws-presets', role: 'radiogroup', 'aria-label': t('presetTitle') },
          ...PRESETS.map((preset) =>
            h(
              'label',
              { key: preset.id, className: 'dshws-preset', 'data-preset': preset.id },
              h('input', {
                type: 'radio',
                name: 'dshws-search-quality',
                className: 'dshws-preset-radio',
                checked: active?.id === preset.id,
                'aria-label': `${t(preset.labelKey)} · ${t(preset.noteKey)}`,
                disabled,
                onChange: () => applyPreset(preset),
              }),
              h('span', { className: 'dshws-preset-name' }, t(preset.labelKey)),
              h('span', { className: 'dshws-preset-note' }, t(preset.noteKey)),
            ),
          ),
        ),
        h(
          'p',
          { className: 'dshws-preset-now', 'data-preset-now': true },
          t('presetNow', {
            name: active === null ? t(presetTouched() ? 'presetCustom' : 'presetFactory') : t(active.labelKey),
            backends: enabled,
            keys: keysPhrase(),
          }),
        ),
      );
    };

    const fieldProps = (row: SettingsRow) => ({ key: row.key, 'data-field': row.key });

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

    const titleRow = (row: SettingsRow, hideTitle?: boolean) =>
      h(
        'div',
        { className: 'dshws-title-row' },
        h('p', { className: 'dshws-row-title', 'aria-hidden': hideTitle === true ? true : undefined }, t(fieldLabelKey(row.key))),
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

    const rowField = (row: SettingsRow, control: RenderNode, note?: RenderNode) =>
      h(
        'div',
        { ...fieldProps(row), className: 'dshws-row' },
        h('div', { className: 'dshws-row-text' }, titleRow(row), note ?? null),
        h('div', { className: 'dshws-row-control' }, control),
      );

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

    const invalidTextOf = (row: SettingsRow, state: DraftField) => {
      if (row.kind === 'order') return t('orderInvalid', { ids: state.unknown.join(', ') });
      if (state.invalidReason === 'integer') return t('numberIntegerInvalid');
      if (row.min !== undefined && row.max !== undefined) return t('numberRangeInvalid', { min: row.min, max: row.max });
      return t('numberInvalid');
    };

    const valueField = (row: SettingsRow) => {
      const state = draft.field(row.key);
      const kind = MODEL_KIND[row.key];
      const candidates = kind === undefined ? [] : models[kind];
      const invalidText = invalidTextOf(row, state);
      const field = h(UI.SettingsValueField, {
        key: 'value',
        id: `dsh-reach-${row.key}`,
        label: t(fieldLabelKey(row.key)),
        hint: undefined,
        text: String(state.value ?? ''),
        overridden: state.draft,
        overriddenLabel: t('unsaved'),
        resetLabel: t('undo'),
        invalid: state.invalid,
        invalidLabel: invalidText,
        numeric: row.kind === 'number',
        disabled,
        onEdit: (text) => draft.edit(row.key, text),
        onReset: () => draft.undo(row.key),
      });
      const menu =
        candidates.length === 0
          ? null
          : selectMenu(row, state, {
              items: candidates.map((id) => ({ id, label: id })),
              label: t('pickModel'),
              open: openMenu === row.key,
            });
      const control = h('div', { className: 'dshws-value-control' }, field);
      return h(
        'div',
        { ...fieldProps(row), className: 'dshws-block dshws-value-block' },
        h('div', { className: 'dshws-value-head' }, titleRow(row, true)),
        menu === null ? control : h('div', { className: 'dshws-value' }, control, menu),
      );
    };

    const menuField = (row: SettingsRow) => {
      const state = draft.field(row.key);
      const open = openMenu === row.key;
      return rowField(
        row,
        selectMenu(row, state, {
          items: (row.options ?? []).map((option) => ({ id: option, label: t(optionLabelKey(option)) })),
          label: t(optionLabelKey(String(state.value ?? ''))),
          open,
          disabled,
        }),
      );
    };

    const switchField = (row: SettingsRow) => {
      const state = draft.field(row.key);
      const missing = capabilityMissingKey(row.key);
      return rowField(
        row,
        h(UI.Switch, {
          checked: state.value === true,
          label: t(fieldLabelKey(row.key)),
          disabled,
          onChange: (next) => draft.edit(row.key, next),
        }),
        missing
          ? h(
              'span',
              {
                key: 'credential',
                className: 'dshws-status dshws-status-warning dshws-row-status',
                'data-capability-missing-key': row.key,
              },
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
        { ...fieldProps(row), className: 'dshws-block' },
        h('div', { className: 'dshws-row-text' }, titleRow(row)),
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

    const groupBody = (rowsInGroup: SettingsRow[]) =>
      h(
        'div',
        {
          hidden: openGroups[rowsInGroup[0].group!] !== true,
          className: 'dshws-group-body',
        },
        ...rowsInGroup.map(fieldNode),
      );

    const backendRow = (backend: BackendRow) => {
      const rowsOfBackend = SETTINGS_UI.filter((row) => row.group === `backend:${backend.id}`);
      const name = t(backend.labelKey);
      const logo = h('span', {
        className: 'dshws-backend-logo',
        'aria-hidden': 'true',
        dangerouslySetInnerHTML: { __html: backend.logo },
      });
      const open = expanded[backend.id] === true;
      const drawerRows = rowsOfBackend.filter((row) => row.control !== 'switch' && row.fold === undefined);
      const shown = drawerRows.filter((row) => row.level === 'common');
      const advanced = drawerRows.filter((row) => row.level !== 'common');
      const reference = referenceOf(backend, draft);
      const slots = slotCount(backend, reference, credentials, extraSlots);
      const configured = reference !== '' && credentials[reference]?.configured === true;
      const message = messages[backend.id];
      const quota = quotas[backend.id];
      const restored = verifyPassed[backend.id] === true;
      const failed = verifyFailed[backend.id] === true;
      const capability = probeCapabilityOf(backend);
      const enabled = draft.field(backend.toggleKey).value === true;
      const touched = switchTouched(backend.toggleKey);
      const keyState =
        backend.keyKind === 'none'
          ? { dot: null, tone: 'neutral', text: t('keyTierNone') }
          : configured
            ? { dot: 'done', tone: 'success', text: t('backendConfigured') }
            : backend.keyKind === 'optional'
              ? { dot: 'done', tone: 'neutral', text: t('backendKeylessTrial') }
              : { dot: touched ? 'warning' : null, tone: touched ? 'warning' : 'neutral', text: t('backendPending') };
      const status = failed
        ? { dot: 'warning', tone: 'warning', text: t('backendUnverified') }
        : restored
          ? {
              dot: 'done',
              tone: 'success',
              text: t(capability === 'fetch' ? 'backendFetchVerified' : 'backendVerified'),
            }
          : enabled
            ? keyState
            : { dot: 'idle', tone: 'neutral', text: t('backendOff') };
      const slotNodes = [];
      for (let slot = 1; slot <= slots; slot += 1) {
        const candidate = keyRefsFor(reference)[slot - 1];
        const slotConfigured = credentials[candidate]?.configured === true;
        const edit = draft.keyState(candidate);
        const stored = slotConfigured && !edit.clear;
        const slotLabel = backend.special === 'cookie' ? t('cookieSlot') : t('keySlot', { n: slot });
        slotNodes.push(
          h(
            'div',
            {
              key: `slot-${slot}`,
              className: stored ? 'dshws-key-slot dshws-key-slot-saved' : 'dshws-key-slot',
              'data-secret': `${backend.id}:${slot}`,
            },
            stored
              ? h('span', { className: 'dshws-key-saved' }, t('keySlotConfigured', { label: slotLabel }))
              : h(UI.SettingsSecretField, {
                  id: `dsh-reach-${backend.id}-key-${slot}`,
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
                    if (edit.clear) {
                      draft.keyDrop(candidate);
                      return;
                    }
                    if (slotConfigured) {
                      draft.keyClear(candidate);
                      return;
                    }
                    draft.keyEdit(candidate, '');
                    setExtraSlots((current) => ({
                      ...current,
                      [backend.id]: Math.max(0, (current[backend.id] ?? 0) - 1),
                    }));
                  },
                },
                edit.clear ? t('undo') : t('removeKey'),
              ),
            ),
          ),
        );
      }
      return h(
        'div',
        { key: backend.id, className: 'dshws-backend-row', 'data-backend': backend.id, 'data-key-tier': backend.keyKind },
        h(
          'div',
          { className: 'dshws-row dshws-backend-head', 'data-field': backend.toggleKey },
          h(
            'div',
            { className: 'dshws-backend-main' },
            h(UI.DisclosureRow, {
              icon: h(UI.IconChevronDownOutlineRegular, { size: 14 }),
              title: h('span', { className: 'dshws-backend-title' }, logo, name),
              open,
              expandable: true,
              expandOnRowClick: true,
              className: 'dshws-backend-disclosure',
              keepContentWhenOpen: true,
              onToggle: () => setExpanded((current) => ({ ...current, [backend.id]: open !== true })),
              titleClassName: 'dshws-backend-name',
              chevronClassName: 'dshws-chevron',
              collapsedContent: h(
                'span',
                { className: `dshws-status dshws-status-${status.tone}` },
                status.dot === null ? null : h(UI.StateDot, { state: status.dot, size: 8 }),
                status.text,
              ),
              headerAccessory: null,
            }),
          ),
          h(
            'div',
            { className: 'dshws-row-control dshws-backend-switch' },
            helpButton(rowOf(backend.toggleKey)),
            h(UI.Switch, {
              checked: enabled,
              label: t('enableBackend', { name }),
              disabled,
              onChange: (next) => draft.edit(backend.toggleKey, next),
            }),
          ),
        ),
        h(
          'div',
          {
            hidden: !open,
            className: 'dshws-backend-body',
            'data-backend-body': backend.id,
          },
          h('p', { className: 'dshws-backend-desc' }, t(backend.descKey)),
          ...shown.map(fieldNode),
          advanced.length === 0
            ? null
            : h(
                'div',
                { key: 'advanced', 'data-group': `${backend.id}:advanced` },
                h(
                  UI.Button,
                  {
                    variant: 'ghost',
                    size: 'sm',
                    'aria-expanded': advancedOpen[backend.id] === true,
                    onClick: () => setAdvancedOpen((current) => ({ ...current, [backend.id]: current[backend.id] !== true })),
                  },
                  advancedOpen[backend.id] === true
                    ? t('collapseGroup', { name: t('advanced') })
                    : t('expandGroup', { name: t('advanced') }),
                ),
                h('div', { hidden: advancedOpen[backend.id] !== true, className: 'dshws-group-body' }, ...advanced.map(fieldNode)),
              ),
          backend.refKey === null
            ? null
            : [
                h('p', { key: 'credential-hint', className: 'dshws-note' }, t('credentialHint')),
                h('div', { key: 'key-block', 'data-key-block': backend.id }, ...slotNodes),
              ],
          h(
            'div',
            { className: 'dshws-actions', 'data-backend-actions': backend.id },
            backend.refKey === null
              ? null
              : [
                  slots >= MAX_KEY_REFS || backend.special === 'cookie'
                    ? null
                    : h(
                        UI.Button,
                        {
                          key: 'add-key',
                          variant: 'ghost',
                          size: 'sm',
                          disabled,
                          onClick: () => setExtraSlots((current) => ({ ...current, [backend.id]: (current[backend.id] ?? 0) + 1 })),
                        },
                        t('addKey'),
                      ),
                  keyRefsFor(reference).some((candidate) => credentials[candidate]?.configured === true)
                    ? h(
                        UI.Button,
                        {
                          key: 'clear-keys',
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
                ],
            backend.canVerify
              ? h(
                  UI.Button,
                  {
                    variant: 'outline',
                    size: 'sm',
                    disabled,
                    onClick: () => {
                      void verify(backend);
                    },
                  },
                  busy ? t('verifying') : t(capability === 'fetch' ? 'verifyFetch' : 'verifySearch'),
                )
              : null,
            backend.quota
              ? h(
                  UI.Button,
                  {
                    variant: 'ghost',
                    size: 'sm',
                    disabled,
                    onClick: () => {
                      void readQuota(backend);
                    },
                  },
                  t('quotaLoading'),
                )
              : null,
            backend.special === 'models'
              ? h(
                  UI.Button,
                  {
                    variant: 'ghost',
                    size: 'sm',
                    disabled,
                    onClick: () => {
                      void loadModels();
                    },
                  },
                  t('loadModels'),
                )
              : null,
          ),
          quota === undefined ? null : h('p', { className: 'dshws-note', 'data-quota': backend.id }, t('quotaLabel', { text: quota })),
          message === undefined
            ? null
            : h(
                'p',
                {
                  role: 'status',
                  className: message.error ? 'dshws-note dshws-note-error' : 'dshws-note',
                  'data-message': backend.id,
                },
                message.text,
              ),
        ),
      );
    };

    const foldCross = (card: CardRow) =>
      SETTINGS_UI.filter(
        (row) => row.card === card.id && row.fold === undefined && row.control === 'switch' && row.level === 'common' && row.group === null,
      );

    const foldCapabilities = (card: CardRow) => [
      ...foldCross(card),
      ...BACKENDS.flatMap((backend) => SETTINGS_UI.filter((row) => row.fold === card.id && row.group === `backend:${backend.id}`)),
    ];

    const foldParams = (card: CardRow) =>
      SETTINGS_UI.filter((row) => row.card === card.id && row.control !== 'switch' && row.level === 'common' && row.group === null);

    const foldGroups = (card: CardRow): string[] => [
      ...new Set(SETTINGS_UI.filter((row) => row.card === card.id && row.group !== null).map((row) => row.group!)),
    ];

    const flag = (key: string) =>
      t('statusFlag', {
        name: t(fieldLabelKey(key)),
        state: draft.field(key).value === true ? t('stateOn') : t('stateOff'),
      });

    const orderCount = (key: string) => {
      const state = draft.field(key);
      const value = state.draft ? state.value : draft.snapshot().value?.[key];
      const parts = Array.isArray(value) ? value : String(value ?? '').split(',');
      return parts.map((part) => String(part).trim()).filter((part) => part.length > 0).length;
    };

    const cardStatus = (card: CardRow) => {
      if (card.id === 'backends') {
        const enabled = BACKENDS.filter((backend) => draft.field(backend.toggleKey).value === true).length;
        const keys = keysPending();
        return [
          t('statusBackends', { total: BACKENDS.length, enabled }),
          keys === 0 ? null : t('statusBackendsKeys', { keys: keysPhrase() }),
        ]
          .filter((part) => part !== null)
          .join('');
      }
      if (card.id === 'search') {
        const blocked = SETTINGS_UI.filter((row) => capabilityMissingKey(row.key)).length;
        return [...foldCross(card).map((row) => flag(row.key)), blocked === 0 ? null : t('capabilityBlockedSummary', { count: blocked })]
          .filter((part) => part !== null)
          .join(' · ');
      }
      if (card.id === 'fetch') {
        const mode = String(draft.field('fetchMode').value ?? '');
        return [t('statusMode', { mode: t(optionLabelKey(mode)) }), ...foldCross(card).map((row) => flag(row.key))].join(' · ');
      }
      const byRole = draft.field('intentRouting').value === true;
      return [
        t(byRole ? 'statusRoutingRole' : 'statusRoutingTable'),
        t('statusRoutingCounts', { search: orderCount('defaultSearchOrder'), fetch: orderCount('fetchOrder') }),
      ].join(' · ');
    };

    const groupNode = (card: CardRow, group: string) => {
      const rowsInGroup = SETTINGS_UI.filter((row) => row.card === card.id && row.group === group);
      const open = openGroups[group] === true;
      return h(
        'div',
        { key: group, className: 'dshws-group', 'data-group': group },
        h(UI.DisclosureRow, {
          icon: h(UI.IconChevronDownOutlineRegular, { size: 14 }),
          title: t(groupTitleKey(group)),
          open,
          expandable: true,
          onToggle: () => setOpenGroups((current) => ({ ...current, [group]: current[group] !== true })),
          chevronClassName: 'dshws-chevron',
          titleClassName: 'dshws-group-name',
        }),
        groupBody(rowsInGroup),
      );
    };

    const cardNode = (card: CardRow) => {
      if (card.id === 'backends') {
        return h(
          'section',
          { key: card.id, className: 'dshws-card', 'data-card': card.id },
          h('h3', { className: 'dshws-card-title' }, t(card.titleKey)),
          h('p', { className: 'dshws-card-status' }, cardStatus(card)),
          h('div', { className: 'dshws-card-body' }, ...BACKENDS.map(backendRow)),
        );
      }
      const open = openGroups[card.id] === true;
      const bodyId = `dsh-reach-fold-${card.id}`;
      const capabilities = foldCapabilities(card).length;
      const count =
        capabilities > 0
          ? t('summaryCapabilities', { count: capabilities })
          : t('summaryParameters', { count: SETTINGS_UI.filter((row) => row.card === card.id).length });
      return h(
        'section',
        { key: card.id, className: 'dshws-card dshws-fold', 'data-card': card.id, 'data-open': open ? 'true' : 'false' },
        h(
          'h3',
          { className: 'dshws-card-title dshws-fold-head' },
          h(
            'button',
            {
              type: 'button',
              className: 'dshws-fold-toggle',
              'aria-expanded': open,
              'aria-controls': bodyId,
              onClick: () => setOpenGroups((current) => ({ ...current, [card.id]: current[card.id] !== true })),
            },
            h('span', { className: 'dshws-fold-title' }, t(card.titleKey)),
            h('span', { className: 'dshws-card-status' }, cardStatus(card)),
            h('span', { className: 'dshws-fold-count' }, count),
            h(UI.IconChevronDownOutlineRegular, { size: 14, className: 'dshws-chevron' }),
          ),
        ),
        h(
          'div',
          { id: bodyId, hidden: !open, className: 'dshws-card-body', 'data-fold-body': card.id },
          ...foldCapabilities(card).map(fieldNode),
          ...foldParams(card).map(fieldNode),
          ...foldGroups(card).map((group) => groupNode(card, group)),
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
        state: { ...shell, failed: false, saving: shell.saving || busy },
        onSave: () => {
          void savePage();
        },
        onDiscard: () => draft.discard(),
        children: [
          presetBand(),
          ...CARDS.map(cardNode),
          credentialsError
            ? h('p', { key: 'credentials-error', className: 'dshws-note dshws-note-error', role: 'status' }, t('credentialsFailed'))
            : null,
          keyConflict === null
            ? null
            : h(
                'p',
                { key: 'key-conflict', className: 'dshws-note dshws-note-error', role: 'status', 'data-key-conflict': true },
                t(keyConflict === 'unreadable' ? 'keyConflictUnreadable' : 'keyChangedElsewhere'),
              ),
          modelMessage.length === 0 ? null : h('p', { key: 'models-message', className: 'dshws-note', role: 'status' }, modelMessage),
          draft.failureKind === null
            ? null
            : h(
                'p',
                { key: 'save-failure', className: 'dshws-note dshws-note-error', role: 'alert', 'data-save-failure': true },
                saveFailureText(),
              ),
        ].filter((node) => node !== null),
      }),
    );
  }

  return SettingsPage;
}
