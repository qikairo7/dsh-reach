import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { DEFAULT_SETTINGS, SETTINGS_SPEC } from '../../src/settings.ts';
import type { SettingsOperation, SettingsSnapshot } from '../../src/client/host.ts';
import type { BackendRow, CardRow, SettingsRow } from '../../src/client/catalog.ts';

export interface ClientDefinition {
  id: string;
  splitKeyInput: (...args: unknown[]) => unknown;
  applyKeyPlan: (...args: unknown[]) => unknown;
  humanizeVerifyError: (...args: unknown[]) => unknown;
  SETTINGS_UI: SettingsRow[];
  BACKENDS: BackendRow[];
  PROVIDER_IDS: string[];
  CARDS: CardRow[];
  factory(require: (name: string) => unknown): {
    inject: string[];
    apply(ctx: unknown): void;
  };
}

export interface SettingsSection extends SettingsSnapshot {
  status: 'ready';
  value: Record<string, unknown>;
  base: Record<string, unknown>;
  user: Record<string, unknown>;
  revision: number;
  writable: boolean;
}

export interface ClientFixtureOptions {
  fetch?: typeof fetch;
  definition?: ClientDefinition;
  section?: SettingsSection;
  locale?: 'en' | 'zh';
  primitives?: Record<string, unknown>;
  describe?: (...args: unknown[]) => unknown | Promise<unknown>;
  mutate?: (namespace: string, operations: SettingsOperation[], revision?: number) => unknown | Promise<unknown>;
  credentialsDescribe?: (refs: string[]) => unknown | Promise<unknown>;
  setCredential?: (ref: string, value: string) => unknown | Promise<unknown>;
  unsetCredential?: (ref: string) => unknown | Promise<unknown>;
  formMutate?: (operations: SettingsOperation[], expectedRevision?: number) => boolean | Promise<boolean>;
}

export interface FixtureProps {
  [name: string]: unknown;
  onClick?: () => void;
  onChange?: (event: { target: { value?: string; checked?: boolean } }) => void;
  disabled?: boolean;
  value?: string;
}

export interface FixtureNode {
  type: string | undefined;
  props: FixtureProps;
  children: FixtureElement[];
}

export interface FixtureText {
  text: string;
}

export type FixtureElement = FixtureNode | FixtureText | FixtureElement[];

export interface FakeReactHarness {
  React: Record<string, unknown>;
  setterLog: Array<{ value: unknown }>;
  reset(): void;
  render(page: unknown): FixtureElement;
  readonly dirty: boolean;
  renderUntilSettled(page: unknown, options?: { rounds?: number; ticks?: number }): Promise<FixtureElement>;
}

export interface SettingsHarness {
  ctx: Record<string, unknown>;
  section: SettingsSection;
  dicts: Record<string, unknown>;
  registrations: string[];
  pages: Array<{ spec: Record<string, unknown>; component: (props: Record<string, unknown>) => unknown }>;
  settingsDescribeCalls: unknown[][];
  settingsMutateCalls: Array<{ namespace: string; operations: SettingsOperation[]; revision: number | undefined }>;
  credentialsDescribeCalls: string[][];
  credentialSetCalls: Array<[string, string]>;
  credentialUnsetCalls: string[];
  formMutateCalls: Array<{ ops: SettingsOperation[]; expectedRevision: number | undefined }>;
  notify(): void;
}

export interface SettingsPage {
  definition: ClientDefinition;
  fake: FakeReactHarness;
  harness: SettingsHarness;
  plugin: { inject: string[]; apply(ctx: unknown): void };
  page: (props: Record<string, unknown>) => unknown;
  state: { tree: FixtureElement };
  getTree(): FixtureElement;
  settle(): Promise<FixtureElement>;
  remount(): Promise<FixtureElement>;
}

interface ClientSandbox extends Record<string, unknown> {
  window: {
    __ModuleLoader__: {
      load(value: ClientDefinition): void;
    };
  };
  AbortSignal: typeof AbortSignal;
  fetch?: typeof fetch;
}

export function loadClientDefinition(options: ClientFixtureOptions = {}): ClientDefinition | undefined {
  let definition: ClientDefinition | undefined;
  const sandbox: ClientSandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
          definition = value;
        },
      },
    },
    AbortSignal,
  };
  if (typeof options.fetch === 'function') sandbox.fetch = options.fetch;
  let source: string;
  try {
    source = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`client.js 是 src/client/index.ts 的构建产物，读不到：先跑 pnpm build（${detail}）`);
  }
  vm.runInNewContext(source, sandbox);
  return definition;
}

type Callable = (...args: unknown[]) => unknown;

interface HookInstance {
  hooks: unknown[];
  cursor: number;
}

interface EffectRecord {
  deps: unknown[] | undefined;
  cleanup: Callable | undefined;
}

interface VirtualNode {
  type: string | Callable | undefined;
  props: FixtureProps;
  children: unknown[];
}

type ExpandResult = FixtureElement | null;

function isCallable(value: unknown): value is Callable {
  return typeof value === 'function';
}

function isEffectRecord(value: unknown): value is EffectRecord {
  return value !== null && typeof value === 'object' && 'deps' in value && 'cleanup' in value;
}

function sameDependencies(previous: unknown[] | undefined, next: unknown[] | undefined): boolean {
  return (
    previous !== undefined &&
    next !== undefined &&
    previous.length === next.length &&
    previous.every((value, index) => Object.is(value, next[index]))
  );
}

function isFixtureProps(value: unknown): value is FixtureProps {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if ('onClick' in value && value.onClick !== undefined && !isCallable(value.onClick)) return false;
  if ('onChange' in value && value.onChange !== undefined && !isCallable(value.onChange)) return false;
  if ('disabled' in value && value.disabled !== undefined && typeof value.disabled !== 'boolean') return false;
  if ('value' in value && value.value !== undefined && typeof value.value !== 'string') return false;
  return true;
}

function isVirtualNode(value: unknown): value is VirtualNode {
  if (value === null || typeof value !== 'object') return false;
  if (!('type' in value) || !('props' in value) || !('children' in value)) return false;
  return (
    (value.type === undefined || typeof value.type === 'string' || isCallable(value.type)) &&
    isFixtureProps(value.props) &&
    Array.isArray(value.children)
  );
}

function createFakeReact(): FakeReactHarness {
  const instances = new Map<Callable, HookInstance>();
  const setterLog: Array<{ value: unknown }> = [];
  let current: HookInstance | null = null;
  let dirty = false;
  let pendingEffects: Callable[] = [];

  const instanceFor = (component: Callable): HookInstance => {
    let instance = instances.get(component);
    if (instance === undefined) {
      instance = { hooks: [], cursor: 0 };
      instances.set(component, instance);
    }
    return instance;
  };

  const React = {
    createElement(type: unknown, props: FixtureProps | null | undefined, ...children: unknown[]): VirtualNode {
      assert(type === undefined || typeof type === 'string' || isCallable(type));
      return { type, props: props ?? {}, children };
    },
    useState(initial: unknown) {
      assert(current !== null);
      const instance = current;
      const slot = instance.cursor++;
      if (!(slot in instance.hooks)) {
        instance.hooks[slot] = isCallable(initial) ? initial() : initial;
      }
      const setter = (next: unknown) => {
        setterLog.push({ value: next });
        const previous = instance.hooks[slot];
        instance.hooks[slot] = isCallable(next) ? next(previous) : next;
        dirty = true;
      };
      return [instance.hooks[slot], setter];
    },
    useCallback(callback: unknown) {
      assert(current !== null);
      assert(isCallable(callback));
      const instance = current;
      const slot = instance.cursor++;
      if (!(slot in instance.hooks)) instance.hooks[slot] = callback;
      return instance.hooks[slot];
    },
    useEffect(effect: unknown, deps?: unknown) {
      assert(current !== null);
      assert(isCallable(effect));
      const instance = current;
      const slot = instance.cursor++;
      const nextDeps: unknown[] | undefined = Array.isArray(deps) ? deps : undefined;
      const previous = instance.hooks[slot];
      if (isEffectRecord(previous) && sameDependencies(previous.deps, nextDeps)) return;
      pendingEffects.push(() => {
        const current = instance.hooks[slot];
        if (isEffectRecord(current)) current.cleanup?.();
        const cleanup = effect();
        instance.hooks[slot] = { deps: nextDeps, cleanup: isCallable(cleanup) ? cleanup : undefined };
      });
    },
  };

  const renderComponent = (component: Callable, props: FixtureProps): unknown => {
    const instance = instanceFor(component);
    const previous = current;
    current = instance;
    instance.cursor = 0;
    try {
      return component(props);
    } finally {
      current = previous;
    }
  };

  const expand = (node: unknown): ExpandResult => {
    if (node === null || node === undefined || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return { text: String(node) };
    if (Array.isArray(node)) {
      const expanded: FixtureElement[] = [];
      for (const child of node) {
        const result = expand(child);
        if (result !== null) expanded.push(result);
      }
      return expanded;
    }
    if (!isVirtualNode(node)) throw new Error('React render returned an unsupported node');
    if (isCallable(node.type)) {
      const children = node.children.length > 0 ? node.children : node.props.children;
      return expand(renderComponent(node.type, { ...node.props, children }));
    }
    const children: FixtureElement[] = [];
    for (const child of node.children) {
      const expanded = expand(child);
      if (expanded === null) continue;
      if (Array.isArray(expanded)) children.push(...expanded);
      else children.push(expanded);
    }
    return { type: node.type, props: node.props, children };
  };

  return {
    React,
    setterLog,

    reset() {
      instances.clear();
    },
    render(page) {
      assert(isCallable(page));
      pendingEffects = [];
      dirty = false;
      const tree = expand(renderComponent(page, {}));
      assert(tree !== null);
      for (const effect of pendingEffects) effect();
      return tree;
    },
    get dirty() {
      return dirty;
    },

    async renderUntilSettled(page, { rounds = 60, ticks = 800 } = {}) {
      for (let round = 0; round < rounds; round += 1) {
        const tree = this.render(page);
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        if (!this.dirty) return tree;
      }
      throw new Error('settings page did not settle');
    },
  };
}

interface SwitchProps {
  checked?: boolean;
  onChange: (value: boolean) => void;
  label?: string;
  disabled?: boolean;
  title?: string;
}

interface SegmentedControlOption {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
}

interface SegmentedControlProps {
  id: string;
  value: string;
  options: readonly SegmentedControlOption[];
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
}

interface SettingsValueFieldProps {
  id: string;
  label: string;
  hint?: string;
  help?: { label: string; content: string };
  text: string;
  overridden: boolean;
  invalid: boolean;
  overriddenLabel: string;
  resetLabel: string;
  invalidLabel: string;
  disabled: boolean;
  onEdit: (text: string) => void;
  onReset: () => void;
  numeric: boolean;
  placeholder?: string;
}

interface SettingsSecretFieldProps {
  id: string;
  label: string;
  hint: string;
  text: string;
  disabled: boolean;
  onEdit: (text: string) => void;
  configured: boolean;
  stateLabel: string;
}

interface SettingsFormProps {
  labels: {
    unavailable: string;
    readOnly: string;
    saveFailed: string;
    save: string;
    saving: string;
  };
  state: {
    available: boolean;
    writable: boolean;
    failed: boolean;
    dirty: boolean;
    invalid: boolean;
    saving: boolean;
  };
  onSave: () => void;
  onDiscard?: () => void;
  children?: unknown;
}

interface MenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  title?: string;
}

interface MenuProps {
  open: boolean;
  anchor?: unknown;
  items?: readonly MenuItem[];
  children?: readonly unknown[];
  selectedId?: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}

interface MenuItemButtonProps {
  children?: unknown;
  onSelect?: () => void;
  current?: boolean;
  disabled?: boolean;
}

interface StateDotProps {
  state?: string;
  size?: number;
}

interface ButtonProps extends FixtureProps {
  variant?: string;
  size?: string;
  icon?: unknown;
  children?: unknown;
}

interface TagProps {
  tone?: string;
  children?: unknown;
}

interface DisclosureRowProps {
  icon?: unknown;
  title?: unknown;
  open?: boolean;
  expandable?: boolean;
  expandOnRowClick?: boolean;
  onToggle?: () => void;
  collapsedContent?: unknown;
  headerAccessory?: unknown;
  children?: unknown;
}

function createPrimitivesStubs(helpOpenIds: Set<string> = new Set()) {
  const h = (type: string, props: FixtureProps | null | undefined, ...children: unknown[]): VirtualNode => ({
    type,
    props: props ?? {},
    children,
  });

  const Switch = ({ checked, onChange, label, disabled = false, title }: SwitchProps) =>
    h('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': checked === true,
      'aria-label': label,
      title,
      disabled,
      onClick: () => {
        onChange(checked !== true);
      },
    });

  const SegmentedControl = ({ id, value, options, onChange, label, disabled = false }: SegmentedControlProps) =>
    h(
      'div',
      { role: 'tablist', 'aria-label': label },
      h('span', { 'aria-hidden': 'true' }),
      ...options.map((option) =>
        h(
          'button',
          {
            id: `${id}-${option.value}`,
            type: 'button',
            role: 'tab',
            'aria-selected': option.value === value,
            'aria-controls': `${id}-${option.value}-panel`,
            'tabIndex': option.value === value ? 0 : -1,
            disabled: disabled || option.disabled === true,
            title: option.title,
            onClick: () => {
              if (option.value !== value) onChange(option.value);
            },
          },
          option.label,
        ),
      ),
    );

  const SettingsValueField = ({
    id,
    label,
    hint,
    help,
    text,
    overridden,
    invalid,
    overriddenLabel,
    resetLabel,
    invalidLabel,
    disabled,
    onEdit,
    onReset,
    numeric,
    placeholder,
  }: SettingsValueFieldProps) => {
    const helpOpen = helpOpenIds.has(id);
    const helpId = `${id}-help`;
    const messageId = `${id}-message`;
    const hasMessage = hasValueMessage(invalid, hint);
    const describedBy = [hasMessage ? messageId : '', helpOpen ? helpId : ''].filter(Boolean).join(' ');
    return h(
      'div',
      { 'data-control': 'value' },
      h('label', { htmlFor: id }, label),
      help === undefined
        ? null
        : h('button', {
            type: 'button',
            'aria-label': help.label,
            'aria-expanded': helpOpen,
            'aria-controls': helpId,
            onClick: () => {
              if (helpOpenIds.has(id)) helpOpenIds.delete(id);
              else helpOpenIds.add(id);
            },
          }),
      overridden
        ? h('span', { 'data-overridden': true }, overriddenLabel, h('button', { type: 'button', disabled, onClick: onReset }, resetLabel))
        : null,
      h('input', {
        id,
        type: 'text',
        inputMode: numeric === true ? 'numeric' : undefined,
        value: text,
        placeholder: placeholder ?? '',
        disabled,
        ...(invalid === true ? { 'aria-invalid': true } : {}),
        'aria-describedby': describedBy || undefined,
        onChange: (event) => {
          const value = event.target.value;
          assert(value !== undefined);
          onEdit(value);
        },
      }),
      hasMessage ? h('p', { id: messageId, 'data-invalid': invalid === true }, invalid ? invalidLabel : hint) : null,
      help !== undefined && helpOpen ? h('div', { id: helpId, role: 'region', 'aria-label': help.label }, help.content) : null,
    );
  };

  const SettingsSecretField = ({ id, label, hint, text, disabled, onEdit, configured, stateLabel }: SettingsSecretFieldProps) =>
    h(
      'div',
      { 'data-control': 'secret' },
      h('label', { htmlFor: id }, label),
      h('span', { 'data-configured': configured === true }, stateLabel),
      h('input', {
        id,
        type: 'password',
        autoComplete: 'new-password',
        value: text,
        disabled,
        onChange: (event) => {
          const value = event.target.value;
          assert(value !== undefined);
          onEdit(value);
        },
      }),
      h('p', null, hint),
    );

  const SettingsForm = ({ labels, state, onSave, onDiscard, children }: SettingsFormProps) =>
    state.available !== true
      ? h('p', { role: 'status' }, labels.unavailable)
      : h(
          'div',
          { 'data-form': true },
          state.writable !== true ? h('p', { role: 'status' }, labels.readOnly) : null,
          children,
          h(
            'div',
            { 'data-footer': true },
            state.failed === true ? h('p', { role: 'status' }, labels.saveFailed) : null,
            h(
              'button',
              {
                type: 'button',
                disabled: state.dirty !== true || state.invalid === true || state.saving === true,
                onClick: onSave,
              },
              state.saving === true ? labels.saving : labels.save,
            ),
          ),
          onDiscard === undefined ? null : h('span', { 'data-discard': true }),
        );

  const Menu = ({ open, anchor, items = [], children, selectedId, onSelect, onClose }: MenuProps) =>
    h(
      'div',
      { 'data-menu': true },
      anchor,
      open === true
        ? h(
            'div',
            { role: 'menu' },
            ...items.map((item) =>
              h(
                'button',
                {
                  key: item.id,
                  type: 'button',
                  role: 'menuitem',
                  'data-id': item.id,
                  'aria-current': selectedId === item.id ? 'true' : undefined,
                  disabled: item.disabled === true,
                  onClick: () => {
                    onSelect(item.id);
                  },
                },
                item.label,
              ),
            ),
            ...(children ?? []),
            h('button', { type: 'button', 'data-close': true, onClick: onClose }, 'close'),
          )
        : null,
    );

  const MenuItemButton = ({ children, onSelect, current, disabled }: MenuItemButtonProps) =>
    h(
      'button',
      {
        type: 'button',
        role: 'menuitem',
        'aria-current': current === true ? 'true' : undefined,
        disabled: disabled === true,
        onClick: onSelect,
      },
      children,
    );

  const Checkbox = ({ checked, onChange, label, disabled = false, title }: SwitchProps) =>
    h(
      'label',
      { title },
      h('input', {
        type: 'checkbox',
        checked: checked === true,
        disabled,
        onChange: (event) => {
          const next = event.target.checked;
          assert(next !== undefined);
          onChange(next);
        },
      }),
      h('span', null, label),
    );

  const StateDot = ({ state, size }: StateDotProps) => h('span', { 'data-state': state, 'aria-hidden': 'true', 'data-size': size });

  const Button = ({ variant: _variant, size: _size, icon, children, ...rest }: ButtonProps) =>
    h('button', { type: 'button', ...rest }, icon ?? null, children);

  const Tag = ({ tone = 'outline', children }: TagProps) => h('span', { 'data-tone': tone }, children);

  const DisclosureRow = ({
    icon,
    title,
    open,
    expandable,
    expandOnRowClick,
    onToggle,
    collapsedContent,
    headerAccessory,
    children,
  }: DisclosureRowProps) =>
    h(
      'div',
      {
        'data-disclosure': true,
        'data-open': open === true ? 'true' : 'false',
        'data-expand-on-row': expandOnRowClick === true ? 'true' : 'false',
      },
      h(
        'div',
        { 'data-disclosure-header': true },
        h(
          'div',
          { 'data-disclosure-row': true },
          expandable === true
            ? h(
                'button',
                {
                  type: 'button',
                  'data-disclosure-toggle': true,
                  'aria-expanded': open === true,
                  ...(typeof title === 'string' ? { 'aria-label': title } : {}),
                  onClick: onToggle,
                },
                icon ?? null,
              )
            : (icon ?? null),
          h('span', { 'data-disclosure-title': true }, title),
          collapsedContent ?? null,
        ),
        headerAccessory ?? null,
      ),
      open === true ? h('div', { 'data-disclosure-body': true }, children ?? null) : null,
    );
  return {
    Switch,
    SegmentedControl,
    SettingsValueField,
    SettingsSecretField,
    SettingsForm,
    Menu,
    MenuItemButton,
    Checkbox,
    StateDot,
    Button,
    Tag,
    DisclosureRow,
  };
}

function hasValueMessage(invalid: boolean | undefined, hint: string | undefined): boolean {
  return invalid === true || (typeof hint === 'string' && hint.length > 0);
}

function createFakeRequire(React: Record<string, unknown>, primitives: Record<string, unknown> = createPrimitivesStubs()) {
  return (name: string) => {
    if (name === 'react') return React;
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives;
    throw new Error(
      `unexpected require: ${name}. The fixture issues only the host module table (react, @deepseek-ai/dsh-client-ui-primitives); third-party packages must be inlined at build time, not required. See DESIGN.md section 3 (组件来源).`,
    );
  };
}

function createFakeCtx(options: ClientFixtureOptions = {}): SettingsHarness {
  const dicts: Record<string, unknown> = {};
  const registrations: string[] = [];
  const pages: Array<{ spec: Record<string, unknown>; component: (props: Record<string, unknown>) => unknown }> = [];
  const settingsDescribeCalls: unknown[][] = [];
  const settingsMutateCalls: Array<{ namespace: string; operations: SettingsOperation[]; revision: number | undefined }> = [];
  const credentialsDescribeCalls: string[][] = [];
  const credentialSetCalls: Array<[string, string]> = [];
  const credentialUnsetCalls: string[] = [];
  const formMutateCalls: Array<{ ops: SettingsOperation[]; expectedRevision: number | undefined }> = [];
  const listeners = new Set<() => void>();

  const section = options.section ?? {
    status: 'ready',
    value: {},
    base: {},
    user: {},
    revision: 1,
    writable: true,
  };

  const form = {
    getSnapshot: () => section,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async mutate(ops: SettingsOperation[], expectedRevision?: number) {
      formMutateCalls.push({ ops, expectedRevision });
      const accepted = options.formMutate === undefined ? true : await options.formMutate(ops, expectedRevision);
      if (accepted === true) {
        for (const op of ops) {
          const key = op.path[0];
          if (key === undefined) continue;
          if (op.op === 'set') section.value = { ...section.value, [key]: op.value };
          else if (op.op === 'unset') {
            const next = { ...section.value };
            delete next[key];
            section.value = next;
          }
        }
        section.revision = (section.revision ?? 0) + 1;
      }
      for (const listener of listeners) listener();
      return accepted;
    },
  };

  const ctx = {
    effect(effect: () => unknown) {
      effect();
      return () => {};
    },
    locale: {
      register(namespace: string, value: Record<string, unknown>) {
        dicts[namespace] = value;
      },
      bind(namespace: string) {
        const bundle = dicts[namespace];
        const requested = options.locale ?? 'en';
        const entries = bundle !== null && typeof bundle === 'object' ? Object.entries(bundle) : [];
        const source =
          entries.find(([language]) => language === requested)?.[1] ?? entries.find(([language]) => language === 'en')?.[1] ?? bundle;
        const table: Record<string, unknown> = {};
        if (source !== null && typeof source === 'object') {
          for (const [key, value] of Object.entries(source)) table[key] = value;
        }
        return (key: string, params?: Record<string, string | number | undefined>) => {
          const template = typeof table[key] === 'string' ? table[key] : key;
          if (params === undefined) return template;
          return Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), template);
        };
      },
    },
    slots: {
      inject(name: string, register: () => void) {
        registrations.push(name);
        register();
      },
      register(spec: Record<string, unknown>, component: (props: Record<string, unknown>) => unknown) {
        pages.push({ spec, component });
      },
    },
    remote: {
      settings: {
        async describe(...args: unknown[]) {
          settingsDescribeCalls.push(args);
          return options.describe === undefined ? { ok: true, value: { namespaces: [] } } : options.describe();
        },
        async mutate(namespace: string, operations: SettingsOperation[], revision?: number) {
          settingsMutateCalls.push({ namespace, operations, revision });
          return options.mutate === undefined ? { ok: true } : options.mutate(namespace, operations, revision);
        },
      },
      credentials: {
        async describe(refs: string[]) {
          credentialsDescribeCalls.push(refs);
          return options.credentialsDescribe === undefined ? { ok: true, value: {} } : options.credentialsDescribe(refs);
        },
        async set(ref: string, value: string) {
          credentialSetCalls.push([ref, value]);
          return options.setCredential === undefined ? { ok: true } : options.setCredential(ref, value);
        },
        async unset(ref: string) {
          credentialUnsetCalls.push(ref);
          return options.unsetCredential === undefined ? { ok: true } : options.unsetCredential(ref);
        },
      },
    },
    configForms: {
      get(namespace: string) {
        return { namespace, ...form };
      },
    },
  };

  return {
    ctx,
    section,
    dicts,
    registrations,
    pages,
    settingsDescribeCalls,
    settingsMutateCalls,
    credentialsDescribeCalls,
    credentialSetCalls,
    credentialUnsetCalls,
    formMutateCalls,
    notify: () => {
      for (const listener of listeners) listener();
    },
  };
}

function flatten(node: unknown, out: FixtureElement[] = []): FixtureElement[] {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node as FixtureElement);
  if ('children' in node && Array.isArray(node.children)) for (const child of node.children) flatten(child, out);
  return out;
}

export function textOf(node: FixtureElement): string {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if ('text' in node && typeof node.text === 'string') return node.text;
  return 'children' in node ? (node.children ?? []).map(textOf).join('') : '';
}

export function findNode(
  node: FixtureElement | readonly FixtureElement[] | null | undefined,
  predicate: (entry: FixtureNode) => boolean,
): FixtureNode | undefined {
  return flatten(node).find((entry): entry is FixtureNode => 'type' in entry && typeof entry.type === 'string' && predicate(entry));
}

export function findAll(
  node: FixtureElement | readonly FixtureElement[] | null | undefined,
  predicate: (entry: FixtureNode) => boolean,
): FixtureNode[] {
  return flatten(node).filter((entry): entry is FixtureNode => 'type' in entry && typeof entry.type === 'string' && predicate(entry));
}

export function fieldAnchors(tree: FixtureElement, key: string): FixtureNode[] {
  return findAll(tree, (entry) => entry.props?.['data-field'] === key);
}

export function anchorOf(tree: FixtureElement, key: string): FixtureNode {
  const anchors = fieldAnchors(tree, key);
  if (anchors.length !== 1) throw new Error(`${key} must render exactly one anchor`);
  return anchors[0];
}

export function rowOf(tree: FixtureElement, id: string): FixtureNode {
  const row = findAll(tree, (entry) => entry.props?.['data-backend'] === id)[0];
  if (row === undefined) throw new Error(`the ${id} row must render`);
  return row;
}

export function saveOf(tree: FixtureElement): FixtureNode | undefined {
  return findNode(tree, (entry) => {
    if (entry.type !== 'button') return false;
    const label = textOf(entry);
    return label === 'Save' || label === 'Saving…' || label === '保存' || label === '保存中…';
  });
}

export function addKeyOf(tree: FixtureElement, id: string): FixtureNode {
  const block = findAll(tree, (entry) => entry.props?.['data-key-block'] === id)[0];
  const button = block === undefined ? undefined : findNode(block, (entry) => entry.type === 'button' && textOf(entry) === 'Add key');
  if (button === undefined) throw new Error(`the ${id} row must offer Add key`);
  return button;
}

export async function selectBackend(page: SettingsPage, id: string): Promise<FixtureElement> {
  const tree0 = page.getTree();
  const choice = findNode(rowOf(tree0, id), (entry) => entry.props?.['data-service-choice'] === id);
  if (choice === undefined) throw new Error(`${id} row must offer a service choice`);
  const onClick = choice.props.onClick;
  assert(onClick !== undefined, `${id} service choice must handle clicks`);
  try {
    onClick();
  } catch {
    void 0;
  }
  return page.settle();
}

export async function revealBackend(page: SettingsPage, id: string): Promise<FixtureElement> {
  let tree = page.getTree();
  if (findAll(tree, (entry) => entry.props?.['data-key-block'] === id).length === 0) {
    tree = await selectBackend(page, id);
  }
  return tree;
}

export function settingsSection(overrides: Record<string, unknown> = {}): SettingsSection {
  const value: Record<string, unknown> = {};
  for (const spec of SETTINGS_SPEC) {
    let node: unknown = DEFAULT_SETTINGS;
    for (const part of spec.path.split('.')) {
      node = node !== null && typeof node === 'object' && part in node ? (node as Record<string, unknown>)[part] : undefined;
    }
    value[spec.key] = node;
  }
  const merged = { ...value, ...overrides };
  return {
    status: 'ready',
    value: merged,
    base: { ...value },
    user: {},
    revision: 1,
    writable: true,
  };
}

export function refusalOf(tree: FixtureElement): FixtureNode | undefined {
  return findNode(tree, (entry) => entry.props?.['data-save-failure'] === true);
}

async function ensureSearchMode(page: SettingsPage, mode: string): Promise<FixtureElement> {
  let tree = page.getTree();
  const tab = findAll(
    tree,
    (entry) => entry.props?.role === 'tab' && String(entry.props?.['aria-controls'] ?? '').endsWith(`-${mode}-panel`),
  )[0];
  if (tab === undefined) throw new Error(`search mode ${mode} must render a controlled tab`);
  if (tab.props?.['aria-selected'] !== true) {
    const onClick = tab.props.onClick;
    assert(onClick !== undefined, `search mode ${mode} must handle tab clicks`);
    onClick();
    tree = await page.settle();
  }
  const selected = findAll(
    tree,
    (entry) =>
      entry.props?.role === 'tab' &&
      entry.props?.['aria-selected'] === true &&
      String(entry.props?.['aria-controls'] ?? '').endsWith(`-${mode}-panel`),
  );
  if (selected.length !== 1) throw new Error(`search mode ${mode} did not become selected`);
  return tree;
}

export async function revealSetting(page: SettingsPage, key: string, mode = 'quality'): Promise<FixtureElement> {
  let tree = await ensureSearchMode(page, mode);
  const globalToggle = () => findNode(tree, (entry) => entry.type === 'button' && entry.props?.['aria-controls'] === 'dsh-reach-advanced');
  const advancedToggle = globalToggle();
  if (advancedToggle === undefined) throw new Error('global advanced settings must render a disclosure');
  if (advancedToggle.props?.['aria-expanded'] !== true) {
    const onClick = advancedToggle.props.onClick;
    assert(onClick !== undefined, 'global advanced settings must handle clicks');
    onClick();
    tree = await page.settle();
  }
  const fieldRow = page.definition?.SETTINGS_UI?.find((candidate) => candidate.key === key);
  if (fieldRow !== undefined && fieldRow.card !== 'backends' && fieldAnchors(tree, key).length === 0) {
    const tab = findAll(
      tree,
      (entry) =>
        entry.props?.role === 'tab' &&
        String(entry.props?.id ?? '').startsWith('dsh-reach-advanced-tab-') &&
        String(entry.props?.['aria-controls'] ?? '').endsWith(`-${fieldRow.card}-panel`),
    )[0];
    if (tab !== undefined && tab.props?.['aria-selected'] !== true) {
      const onClick = tab.props.onClick;
      assert(onClick !== undefined, `settings tab for ${key} must handle clicks`);
      onClick();
      tree = await page.settle();
    }
  }
  for (let round = 0; round < 8; round += 1) {
    const card = findAll(tree, (entry) => typeof entry.props?.['data-card'] === 'string' && fieldAnchors(entry, key).length > 0)[0];
    if (card === undefined) break;
    const toggle = findAll(
      card,
      (entry) =>
        entry.type === 'button' &&
        entry.props?.['aria-expanded'] === false &&
        String(entry.props?.className ?? '').match(/dshws-(?:fold|nested)-toggle/u) !== null,
    )[0];
    if (toggle === undefined) break;
    const onClick = toggle.props.onClick;
    assert(onClick !== undefined, `settings toggle for ${key} must handle clicks`);
    onClick();
    tree = await page.settle();
  }
  if (fieldAnchors(tree, key).filter((entry) => entry.props?.hidden !== true).length !== 1)
    throw new Error(`${key} did not become visible after opening its settings route`);
  return tree;
}

export async function stageEdit(page: SettingsPage, id = 'keenable'): Promise<FixtureElement> {
  await revealSetting(page, 'qualityMaxEngines');
  const row = findAll(page.getTree(), (entry) => entry.props?.['data-backend'] === id)[0];
  assert.ok(row, `the ${id} row must render`);
  const toggle = findNode(row, (entry) => entry.type === 'button' && entry.props?.role === 'switch');
  assert.ok(toggle, `the ${id} row must offer a switch`);
  const onClick = toggle.props.onClick;
  assert.ok(onClick, `the ${id} switch must handle clicks`);
  onClick();
  return page.settle();
}

export async function openSettingsPage(options: ClientFixtureOptions = {}): Promise<SettingsPage> {
  const definition = options.definition ?? loadClientDefinition({ fetch: options.fetch });
  if (definition === undefined) throw new Error('client definition did not load');
  const fake = createFakeReact();
  const harness = createFakeCtx(options);
  const helpOpenIds = new Set<string>();
  const primitives = options.primitives ?? createPrimitivesStubs(helpOpenIds);
  const plugin = definition.factory(createFakeRequire(fake.React, primitives));
  plugin.apply(harness.ctx);
  const page = harness.pages[0]?.component;
  if (page === undefined) throw new Error('factory did not register a settings page');
  const state = { tree: await fake.renderUntilSettled(page) };
  return {
    definition,
    fake,
    harness,
    plugin,
    page,
    state,
    getTree: () => state.tree,

    async settle() {
      state.tree = await fake.renderUntilSettled(page);
      return state.tree;
    },

    async remount() {
      fake.reset();
      helpOpenIds.clear();
      state.tree = await fake.renderUntilSettled(page);
      return state.tree;
    },
  };
}
