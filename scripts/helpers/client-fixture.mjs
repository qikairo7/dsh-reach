import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { DEFAULT_SETTINGS, SETTINGS_SPEC } from '../../src/settings.ts';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export function loadClientDefinition(options = {}) {
  let definition;
  const sandbox = {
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
  let source;
  try {
    source = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8');
  } catch (error) {
    throw new Error(`client.js 是 src/client/index.ts 的构建产物，读不到：先跑 pnpm build（${error.message}）`);
  }
  vm.runInNewContext(source, sandbox);
  return definition;
}

export function createFakeReact() {
  const instances = new Map();
  const setterLog = [];
  let current = null;
  let dirty = false;
  let pendingEffects = [];

  const instanceFor = (component) => {
    let instance = instances.get(component);
    if (instance === undefined) {
      instance = { hooks: [], cursor: 0 };
      instances.set(component, instance);
    }
    return instance;
  };

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    useState(initial) {
      const instance = current;
      const slot = instance.cursor++;
      if (!(slot in instance.hooks)) {
        instance.hooks[slot] = typeof initial === 'function' ? initial() : initial;
      }
      const setter = (next) => {
        setterLog.push({ value: next });
        const previous = instance.hooks[slot];
        instance.hooks[slot] = typeof next === 'function' ? next(previous) : next;
        dirty = true;
      };
      return [instance.hooks[slot], setter];
    },
    useCallback(callback) {
      const instance = current;
      const slot = instance.cursor++;
      if (!(slot in instance.hooks)) instance.hooks[slot] = callback;
      return instance.hooks[slot];
    },
    useEffect(effect) {
      const instance = current;
      const slot = instance.cursor++;
      if (!(slot in instance.hooks)) {
        instance.hooks[slot] = true;
        pendingEffects.push(effect);
      }
    },
  };

  const renderComponent = (component, props) => {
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

  const expand = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return { text: String(node) };
    if (Array.isArray(node)) return node.map(expand).filter((child) => child !== null);
    if (typeof node.type === 'function') {
      const children = node.children.length > 0 ? node.children : node.props.children;
      return expand(renderComponent(node.type, { ...node.props, children }));
    }
    const children = [];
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
      pendingEffects = [];
      dirty = false;
      const tree = expand(renderComponent(page, {}));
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

export function createPrimitivesStubs() {
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children });

  const Switch = ({ checked, onChange, label, disabled = false, title }) =>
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

  const SegmentedControl = ({ id, value, options, onChange, label, disabled = false }) =>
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
  }) =>
    h(
      'div',
      { 'data-control': 'value' },
      h('label', { htmlFor: id }, label),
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
        onChange: (event) => {
          onEdit(event.target.value);
        },
      }),
      hasValueMessage(invalid, hint) ? h('p', { 'data-invalid': invalid === true }, invalid ? invalidLabel : hint) : null,
    );

  const SettingsSecretField = ({ id, label, hint, text, disabled, onEdit, configured, stateLabel }) =>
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
          onEdit(event.target.value);
        },
      }),
      h('p', null, hint),
    );

  const SettingsForm = ({ labels, state, onSave, onDiscard, children }) =>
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

  const Menu = ({ open, anchor, items = [], children, selectedId, onSelect, onClose }) =>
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

  const MenuItemButton = ({ children, onSelect, current, disabled }) =>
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

  const Checkbox = ({ checked, onChange, label, disabled = false, title }) =>
    h(
      'label',
      { title },
      h('input', {
        type: 'checkbox',
        checked: checked === true,
        disabled,
        onChange: (event) => {
          onChange(event.target.checked);
        },
      }),
      h('span', null, label),
    );

  const StateDot = ({ state, size }) => h('span', { 'data-state': state, 'aria-hidden': 'true', 'data-size': size });

  const Button = ({ variant: _variant, size: _size, icon, children, ...rest }) =>
    h('button', { type: 'button', ...rest }, icon ?? null, children);

  const Tag = ({ tone = 'outline', children }) => h('span', { 'data-tone': tone }, children);

  const DisclosureRow = ({ icon, title, open, expandable, expandOnRowClick, onToggle, collapsedContent, headerAccessory, children }) =>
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

function hasValueMessage(invalid, hint) {
  return invalid === true || (typeof hint === 'string' && hint.length > 0);
}

export function createFakeRequire(React, primitives = createPrimitivesStubs()) {
  return (name) => {
    if (name === 'react') return React;
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives;
    throw new Error(
      `unexpected require: ${name}. The fixture issues only the host module table (react, @deepseek-ai/dsh-client-ui-primitives); third-party packages must be inlined at build time, not required. See DESIGN.md section 3 (组件来源).`,
    );
  };
}

export function createFakeCtx(options = {}) {
  const dicts = {};
  const registrations = [];
  const pages = [];
  const settingsDescribeCalls = [];
  const settingsMutateCalls = [];
  const credentialsDescribeCalls = [];
  const credentialSetCalls = [];
  const credentialUnsetCalls = [];
  const formMutateCalls = [];
  const listeners = new Set();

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
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async mutate(ops, expectedRevision) {
      formMutateCalls.push({ ops, expectedRevision });
      const accepted = options.formMutate === undefined ? true : await options.formMutate(ops, expectedRevision);
      if (accepted === true) {
        for (const op of ops) {
          if (op.op === 'set') section.value = { ...section.value, [op.path[0]]: op.value };
          else if (op.op === 'unset') {
            const next = { ...section.value };
            delete next[op.path[0]];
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
    effect(effect) {
      effect();
      return () => {};
    },
    locale: {
      register(namespace, value) {
        dicts[namespace] = value;
      },
      bind(namespace) {
        const bundle = dicts[namespace] ?? {};
        const table = bundle.en ?? bundle;
        return (key, params) => {
          const template = table[key] ?? key;
          if (params === undefined) return template;
          return Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), template);
        };
      },
    },
    slots: {
      inject(name, register) {
        registrations.push(name);
        register();
      },
      register(spec, component) {
        pages.push({ spec, component });
      },
    },
    remote: {
      settings: {
        async describe(...args) {
          settingsDescribeCalls.push(args);
          return options.describe === undefined ? { ok: true, value: { namespaces: [] } } : options.describe();
        },
        async mutate(namespace, operations, revision) {
          settingsMutateCalls.push({ namespace, operations, revision });
          return options.mutate === undefined ? { ok: true } : options.mutate(namespace, operations, revision);
        },
      },
      credentials: {
        async describe(refs) {
          credentialsDescribeCalls.push(refs);
          return options.credentialsDescribe === undefined ? { ok: true, value: {} } : options.credentialsDescribe(refs);
        },
        async set(ref, value) {
          credentialSetCalls.push([ref, value]);
          return options.setCredential === undefined ? { ok: true } : options.setCredential(ref, value);
        },
        async unset(ref) {
          credentialUnsetCalls.push(ref);
          return options.unsetCredential === undefined ? { ok: true } : options.unsetCredential(ref);
        },
      },
    },
    configForms: {
      get(namespace) {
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

export function flatten(node, out = []) {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, out);
    return out;
  }
  out.push(node);
  if (node.children !== undefined) for (const child of node.children) flatten(child, out);
  return out;
}

export function textOf(node) {
  if (node.text !== undefined) return node.text;
  return (node.children ?? []).map(textOf).join('');
}

export function findNode(node, predicate) {
  return flatten(node).find((entry) => entry.type !== undefined && predicate(entry));
}

export function findAll(node, predicate) {
  return flatten(node).filter((entry) => entry.type !== undefined && predicate(entry));
}

export function fieldAnchors(tree, key) {
  return findAll(tree, (entry) => entry.props?.['data-field'] === key);
}

export function anchorOf(tree, key) {
  const anchors = fieldAnchors(tree, key);
  if (anchors.length !== 1) throw new Error(`${key} must render exactly one anchor`);
  return anchors[0];
}

export function rowOf(tree, id) {
  const row = findAll(tree, (entry) => entry.props?.['data-backend'] === id)[0];
  if (row === undefined) throw new Error(`the ${id} row must render`);
  return row;
}

export function saveOf(tree) {
  return findNode(tree, (entry) => entry.type === 'button' && (textOf(entry) === 'Save' || textOf(entry) === 'Saving…'));
}

export function addKeyOf(tree, id) {
  const block = findAll(tree, (entry) => entry.props?.['data-key-block'] === id)[0];
  const button = block === undefined ? undefined : findNode(block, (entry) => entry.type === 'button' && textOf(entry) === 'Add key');
  if (button === undefined) throw new Error(`the ${id} row must offer Add key`);
  return button;
}

export async function selectBackend(page, id) {
  const tree0 = page.getTree();
  const choice = findNode(rowOf(tree0, id), (entry) => entry.props?.['data-service-choice'] === id);
  if (choice === undefined) throw new Error(`${id} row must offer a service choice`);
  try {
    choice.props.onClick();
  } catch {
    void 0;
  }
  return page.settle();
}

export async function revealBackend(page, id) {
  let tree = page.getTree();
  if (findAll(tree, (entry) => entry.props?.['data-key-block'] === id).length === 0) {
    tree = await selectBackend(page, id);
  }
  return tree;
}

export function settingsSection(overrides = {}) {
  const value = {};
  for (const spec of SETTINGS_SPEC) {
    let node = DEFAULT_SETTINGS;
    for (const part of spec.path.split('.')) node = node?.[part];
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

export function refusalOf(tree) {
  return findNode(tree, (entry) => entry.props?.['data-save-failure'] === true);
}

export async function ensureSearchMode(page, mode) {
  let tree = page.getTree();
  const tab = findAll(
    tree,
    (entry) => entry.props?.role === 'tab' && String(entry.props?.['aria-controls'] ?? '').endsWith(`-${mode}-panel`),
  )[0];
  if (tab === undefined) throw new Error(`search mode ${mode} must render a controlled tab`);
  if (tab.props?.['aria-selected'] !== true) {
    tab.props.onClick();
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

export async function revealSetting(page, key, mode = 'quality') {
  let tree = await ensureSearchMode(page, mode);
  const globalToggle = () => findNode(tree, (entry) => entry.type === 'button' && entry.props?.['aria-controls'] === 'dsh-reach-advanced');
  const advancedToggle = globalToggle();
  if (advancedToggle === undefined) throw new Error('global advanced settings must render a disclosure');
  if (advancedToggle.props?.['aria-expanded'] !== true) {
    advancedToggle.props.onClick();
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
      tab.props.onClick();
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
    toggle.props.onClick();
    tree = await page.settle();
  }
  if (fieldAnchors(tree, key).filter((entry) => entry.props?.hidden !== true).length !== 1)
    throw new Error(`${key} did not become visible after opening its settings route`);
  return tree;
}

export async function stageEdit(page, id = 'keenable') {
  await revealSetting(page, 'qualityMaxEngines');
  const row = findAll(page.getTree(), (entry) => entry.props?.['data-backend'] === id)[0];
  assert.ok(row, `the ${id} row must render`);
  findNode(row, (entry) => entry.type === 'button' && entry.props?.role === 'switch').props.onClick();
  return page.settle();
}

export async function openSettingsPage(options = {}) {
  const definition = options.definition ?? loadClientDefinition({ fetch: options.fetch });
  const fake = createFakeReact();
  const harness = createFakeCtx(options);
  const primitives = options.primitives ?? createPrimitivesStubs();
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
      state.tree = await fake.renderUntilSettled(page);
      return state.tree;
    },
  };
}
