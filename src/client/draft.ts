import { credentialReferenceKind, MAX_KEY_REFS, SETTINGS_SPEC } from '../settings.ts';
import { BACKENDS, PROVIDER_IDS, rowOf } from './catalog.ts';
import type { BackendRow, SettingsRow } from './catalog.ts';
import type { PluginCtx, ConfigForm, HostAnswer, SettingsOperation, SettingsSnapshot } from './host.ts';

export type KeyPlanWrite = { ref: string; value: string };

type InvalidReason = 'integer' | 'credential-ref';

export type PlannedWrite = { kind: 'set' | 'unset' | 'invalid'; value?: unknown; unknown?: string[]; reason?: InvalidReason };

export type DraftField = {
  value: unknown;
  draft: boolean;
  invalid: boolean;
  invalidReason?: InvalidReason;
  unknown: string[];
  stored: unknown;
};

export type DraftShell = { available: boolean; writable: boolean; dirty: boolean; invalid: boolean; saving: boolean };

export type KeyEdit = { text?: string; clear?: boolean };

export type KeyState = { text: string; draft: boolean; clear: boolean; invalid: boolean };

export type KeyPlan = { writes: KeyPlanWrite[]; clears: string[] };

export type CredentialStatus = Record<string, { configured?: unknown }>;

export interface Draft {
  subscribe(listener: (field?: string) => void): () => void;
  snapshot(): SettingsSnapshot;
  field(key: string): DraftField;
  shell(): DraftShell;
  readonly failureKind: 'credentials' | 'refused' | 'conflict' | 'unreachable' | null;
  edit(key: string, value: unknown): void;
  keyState(ref: string): KeyState;
  keyEdit(ref: string, text: string): void;
  keyClear(ref: string): void;
  keyDrop(ref: string): void;
  keyPlan(): KeyPlan;
  recordCredentialBaseline(status: CredentialStatus): void;
  setCredentialBaseline(ref: string, configured: boolean): void;
  credentialDrift(status: CredentialStatus): string[];
  recordKeyFailure(): void;
  clearKeyFailure(): void;
  undo(key: string): void;
  discard(): void;
  save(): Promise<'blocked' | 'clean' | 'saved' | 'refused' | 'unreachable'>;
}

export type KeyPlanResult = { status: 'saved'; saved: string[] } | { status: 'failed'; saved: string[]; failed: string };

export const splitKeyInput = (value: unknown) =>
  String(value ?? '')
    .split(/[\s,，]+/u)
    .filter((key) => key.length > 0);

export const applyKeyPlan = async (
  writes: KeyPlanWrite[],
  setCredential: (ref: string, value: string) => Promise<HostAnswer | undefined>,
  onSaved?: (ref: string) => void,
): Promise<KeyPlanResult> => {
  const saved: string[] = [];
  for (const write of writes) {
    const result = await setCredential(write.ref, write.value);
    if (result?.ok !== true) return { status: 'failed', saved, failed: write.ref };
    onSaved?.(write.ref);
    saved.push(write.ref);
  }
  return { status: 'saved', saved };
};

export const VERIFY_REASON_KEYS: readonly string[] = [
  'verifyReasonAuth',
  'verifyReasonAnonymousRejected',
  'verifyReasonAnonymousVpnProxyRejected',
  'verifyReasonRateLimited',
  'verifyReasonServer',
  'verifyReasonTimeout',
  'verifyReasonAccountQuota',
  'verifyReasonHttpTimeout',
  'verifyReasonHttpConfiguration',
  'verifyReasonServiceAddressNetwork',
  'verifyReasonProbePausedLocally',
  'verifyReasonZhihuFreeQuotaUnconfirmed',
  'verifyReasonTinyfishBalanceUnconfirmed',
];

export const keyRefsFor = (reference: string): string[] => {
  const base = reference.trim();
  if (credentialReferenceKind(base) !== 'valid') return [];
  return [base, ...Array.from({ length: MAX_KEY_REFS - 1 }, (_, index) => `${base}_${index + 2}`)];
};

export function serverReason(data: { code?: unknown; message?: unknown } | null) {
  if (data === null || typeof data !== 'object') return '';
  const code = typeof data.code === 'string' ? data.code : '';
  const message = typeof data.message === 'string' ? data.message : '';
  if (code && message) return `${code}: ${message}`;
  return message || code;
}

export async function safeCall(call: () => Promise<HostAnswer | undefined>): Promise<HostAnswer> {
  try {
    const result = await call();
    return result ?? { ok: false };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export function isOk(result: HostAnswer | undefined) {
  return result?.ok === true;
}

const splitOrderIds = (text: string) => text.split(/[,;\s]+/u).filter((id) => id.length > 0);

const formatField = (row: SettingsRow, value: unknown) => {
  if (row.control === 'switch') return value === true;
  if (row.control === 'checkgroup') return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  if (row.control === 'menu') return typeof value === 'string' && value.length > 0 ? value : (row.options?.[0] ?? '');
  if (row.kind === 'number') return typeof value === 'number' ? String(value) : '';
  return typeof value === 'string' ? value : '';
};

const INTEGER_FIELDS: readonly string[] = SETTINGS_SPEC.filter(
  (spec) => spec.kind === 'number' && (spec.coerce === 'positive-integer' || spec.coerce === 'non-negative-integer'),
).map((spec) => spec.key);

const CREDENTIAL_REF_FIELDS: ReadonlySet<string> = new Set(
  SETTINGS_SPEC.filter((spec) => spec.kind === 'string' && spec.role === 'credential-ref').map((spec) => spec.key),
);

const planField = (row: SettingsRow, draft: unknown): PlannedWrite => {
  if (row.control === 'switch') return { kind: 'set', value: draft === true };
  if (row.control === 'checkgroup') return { kind: 'set', value: Array.isArray(draft) ? draft : [] };
  if (row.control === 'menu') return { kind: 'set', value: String(draft) };
  const text = typeof draft === 'string' ? draft.trim() : '';
  if (row.kind === 'number') {
    if (text === '') return { kind: 'unset' };
    const value = Number(text);
    if (!Number.isFinite(value)) return { kind: 'invalid' };
    if (INTEGER_FIELDS.includes(row.key) && !Number.isSafeInteger(value)) return { kind: 'invalid', reason: 'integer' };
    if (row.min !== undefined && value < row.min) return { kind: 'invalid' };
    if (row.max !== undefined && value > row.max) return { kind: 'invalid' };
    return { kind: 'set', value };
  }
  if (row.kind === 'order') {
    const unknown = splitOrderIds(text).filter((id) => !PROVIDER_IDS.includes(id.toLowerCase()));
    if (unknown.length > 0) return { kind: 'invalid', unknown };
  }
  if (CREDENTIAL_REF_FIELDS.has(row.key)) {
    const kind = credentialReferenceKind(text);
    if (kind === 'blank') return { kind: 'unset' };
    if (kind === 'invalid') return { kind: 'invalid', reason: 'credential-ref' };
    return { kind: 'set', value: text };
  }
  return text === '' ? { kind: 'unset' } : { kind: 'set', value: text };
};

export function createDraft(scope: ConfigForm) {
  const staged = new Map<string, unknown>();
  const keyEdits = new Map<string, KeyEdit>();
  const listeners = new Set<(field?: string) => void>();
  let baselineRevision: number | undefined;
  let credentialBaseline: Map<string, boolean> | undefined;
  let saving = false;
  let saveFailureKind: 'credentials' | 'refused' | 'conflict' | 'unreachable' | null = null;
  const announce = (field?: string) => {
    for (const listener of listeners) listener(field);
  };
  return {
    subscribe(listener: (field?: string) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot() {
      return scope.getSnapshot();
    },
    field(key: string) {
      const row = rowOf(key);
      const stored = formatField(row, scope.getSnapshot().value?.[key]);
      if (!staged.has(key)) {
        const storedPlan = CREDENTIAL_REF_FIELDS.has(key) ? planField(row, stored) : undefined;
        return {
          value: stored,
          draft: false,
          invalid: storedPlan?.kind === 'invalid',
          invalidReason: storedPlan?.kind === 'invalid' ? storedPlan.reason : undefined,
          unknown: [],
          stored,
        };
      }
      const value = staged.get(key);
      const planned = planField(row, value);
      return {
        value,
        draft: true,
        invalid: planned.kind === 'invalid',
        invalidReason: planned.reason,
        unknown: planned.unknown ?? [],
        stored,
      };
    },
    shell() {
      const snapshot = scope.getSnapshot();
      let invalid = false;
      for (const [key, value] of staged) {
        if (planField(rowOf(key), value).kind === 'invalid') invalid = true;
      }
      for (const edit of keyEdits.values()) {
        if (edit.clear !== true && splitKeyInput(edit.text).length > 1) invalid = true;
      }
      return {
        available: snapshot.status === 'ready',
        writable: snapshot.writable === true,
        dirty: staged.size > 0 || keyEdits.size > 0,
        invalid,
        saving,
      };
    },
    get failureKind() {
      return saveFailureKind;
    },
    edit(key: string, value: unknown) {
      baselineRevision ??= scope.getSnapshot().revision;
      staged.set(key, value);
      saveFailureKind = null;
      announce(key);
    },
    keyState(ref: string): KeyState {
      const edit = keyEdits.get(ref);
      const text = edit?.clear === true ? '' : String(edit?.text ?? '');
      return { text, draft: edit !== undefined, clear: edit?.clear === true, invalid: splitKeyInput(text).length > 1 };
    },
    keyEdit(ref: string, text: string) {
      if (text === '') keyEdits.delete(ref);
      else keyEdits.set(ref, { text });
      saveFailureKind = null;
      announce(ref);
    },
    keyClear(ref: string) {
      keyEdits.set(ref, { clear: true });
      saveFailureKind = null;
      announce(ref);
    },
    keyDrop(ref: string) {
      if (!keyEdits.delete(ref)) return;
      announce(ref);
    },
    keyPlan(): KeyPlan {
      const writes: KeyPlanWrite[] = [];
      const clears: string[] = [];
      for (const [ref, edit] of keyEdits) {
        if (edit.clear === true) clears.push(ref);
        else {
          const keys = splitKeyInput(edit.text);
          if (keys.length === 1) writes.push({ ref, value: keys[0] });
        }
      }
      return { writes, clears };
    },
    recordCredentialBaseline(status: CredentialStatus) {
      credentialBaseline = new Map(Object.entries(status).map(([ref, entry]) => [ref, entry?.configured === true]));
    },
    setCredentialBaseline(ref: string, configured: boolean) {
      credentialBaseline ??= new Map();
      credentialBaseline.set(ref, configured);
    },
    credentialDrift(status: CredentialStatus) {
      if (credentialBaseline === undefined) return [];
      const refs = new Set([...credentialBaseline.keys(), ...Object.keys(status)]);
      const drifted: string[] = [];
      for (const ref of refs) {
        const before = credentialBaseline.get(ref) === true;
        const now = status[ref]?.configured === true;
        if (before !== now) drifted.push(ref);
      }
      return drifted;
    },
    recordKeyFailure() {
      saveFailureKind = 'credentials';
      announce();
    },
    clearKeyFailure() {
      if (saveFailureKind !== 'credentials') return;
      saveFailureKind = null;
      announce();
    },
    undo(key: string) {
      if (!staged.delete(key)) return;
      if (staged.size === 0) baselineRevision = undefined;
      if (saveFailureKind !== 'credentials') saveFailureKind = null;
      announce(key);
    },
    discard() {
      if (staged.size === 0 && keyEdits.size === 0 && saveFailureKind === null) return;
      staged.clear();
      keyEdits.clear();
      baselineRevision = undefined;
      saveFailureKind = null;
      announce();
    },
    async save() {
      const shell = this.shell();
      if (saving || !shell.available || !shell.writable || shell.invalid) return 'blocked';
      const committed = new Map(staged);
      const operations: SettingsOperation[] = [];
      for (const [key, value] of staged) {
        const planned = planField(rowOf(key), value);
        if (planned.kind === 'invalid') return 'blocked';
        operations.push(planned.kind === 'unset' ? { op: 'unset', path: [key] } : { op: 'set', path: [key], value: planned.value });
      }
      if (operations.length === 0) {
        staged.clear();
        announce();
        return 'clean';
      }
      saving = true;
      saveFailureKind = null;
      announce();
      try {
        const accepted = await scope.mutate(operations, baselineRevision);
        if (accepted === true) {
          const revision = scope.getSnapshot().revision;
          for (const [key, value] of committed) {
            if (staged.get(key) === value) staged.delete(key);
          }
          baselineRevision = staged.size === 0 ? undefined : revision;
          return 'saved';
        } else {
          const revision = scope.getSnapshot().revision;
          saveFailureKind = baselineRevision !== undefined && revision !== baselineRevision ? 'conflict' : 'refused';
          baselineRevision = revision;
          return 'refused';
        }
      } catch {
        saveFailureKind = 'unreachable';
        return 'unreachable';
      } finally {
        saving = false;
        announce();
      }
    },
  };
}

export const referenceOf = (backend: BackendRow, draft: Draft) =>
  backend.refKey === null ? '' : String(draft.field(backend.refKey).value ?? '').trim();

export const slotCount = (backend: BackendRow, reference: string, credentials: CredentialStatus, requested: Record<string, number>) => {
  const refs = keyRefsFor(reference);
  if (refs.length === 0) return 0;
  const lastFilled = refs.reduce((last, candidate, index) => (credentials[candidate]?.configured === true ? index + 1 : last), 0);
  return Math.min(MAX_KEY_REFS, Math.max(1, lastFilled, requested[backend.id] ?? 0));
};

export async function readCredentialStatus(ctx: PluginCtx, draft: Draft) {
  const refs = BACKENDS.flatMap((backend) => keyRefsFor(referenceOf(backend, draft)));
  const status: CredentialStatus = {};
  let failed = false;
  for (let i = 0; i < refs.length; i += 60) {
    const batch = refs.slice(i, i + 60);
    const batchResult = await safeCall(() => ctx.remote.credentials.describe(batch));
    if (isOk(batchResult)) Object.assign(status, batchResult.value ?? {});
    else failed = true;
  }
  return { status, failed };
}
