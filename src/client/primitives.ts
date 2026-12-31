import type { Part, PrimitiveInstance } from '@ui-sdk/core';
import { switchPrimitive } from '@ui-sdk/core/switch';
import { checkbox } from '@ui-sdk/core/checkbox';
import { radioGroup } from '@ui-sdk/core/radio';
import { tabs } from '@ui-sdk/core/tabs';
import { input } from '@ui-sdk/core/input';
import { attrs as kernelAttrs, handlers as kernelHandlers, present as kernelPresent, ref as kernelRef } from '@ui-sdk/core/renderer';
import type { HostProps, HostPrimitive, HostPrimitives, HostReact, RenderNode } from './host.ts';
import type { CallAnnotation } from '../callAnnotationTypes.ts';

type Dict = Record<string, unknown>;
type H = HostReact['createElement'];

const BOOLEAN_ATTRS = new Set(['disabled', 'hidden', 'required', 'readOnly', 'inert', 'multiple']);
const EVENT_PROPS: Record<string, string> = {
  click: 'onClick',
  keydown: 'onKeyDown',
  keyup: 'onKeyUp',
  input: 'onChange',
  focus: 'onFocus',
  blur: 'onBlur',
  pointerdown: 'onPointerDown',
  pointermove: 'onPointerMove',
  pointerenter: 'onPointerEnter',
  pointerleave: 'onPointerLeave',
};

function joined(...values: unknown[]): string | undefined {
  const text = values.filter((value): value is string => typeof value === 'string' && value.length > 0).join(' ');
  return text === '' ? undefined : text;
}

function toReactAttr(name: string, value: unknown): [string, unknown] {
  if (name === 'class') return ['className', value];
  if (name === 'for') return ['htmlFor', value];
  if (name === 'tabindex') return ['tabIndex', value];
  if (name.startsWith('aria-') && typeof value === 'string' && (value === 'true' || value === 'false')) return [name, value === 'true'];
  if (BOOLEAN_ATTRS.has(name)) return [name, value !== '' && value !== false];
  return [name, value];
}

function useInstance(react: HostReact, factory: (id: string, initialOptions: Dict) => PrimitiveInstance, options: Dict): PrimitiveInstance {
  const callbacksRef = react.useState(() => {
    const refs: Record<string, { current: unknown }> = {};
    for (const key of Object.keys(options)) {
      if (key.startsWith('on')) refs[key] = { current: undefined };
    }
    return refs;
  })[0];
  const stableCallbacks: Dict = {};
  for (const [key, ref] of Object.entries(callbacksRef)) {
    ref.current = options[key];
    stableCallbacks[key] = (value: unknown) => {
      const fn = ref.current as ((next: unknown) => unknown) | undefined;
      return fn?.(value);
    };
  }
  const [instance] = react.useState(() => factory(`reach-${Math.random().toString(36).slice(2, 10)}`, { ...options, ...stableCallbacks }));
  const [, bump] = react.useState(0);
  instance.setOptions({ ...options, ...stableCallbacks, id: instance.id });
  react.useEffect(() => instance.subscribe(() => bump((value) => value + 1)), [instance]);
  react.useEffect(() => () => instance.destroy(), [instance]);
  return instance;
}

const FRAMEWORK_HOST = {
  by: 'framework' as const,
  attaches: ['click', 'keydown', 'keyup', 'input', 'focus', 'blur', 'pointerdown'],
};

function partBindings(react: HostReact, part: Part, extra: Dict, tag: string, ...children: RenderNode[]): RenderNode {
  if (!part || !('owner' in part)) return null;
  commitProps(part, extra);
  if (!kernelPresent(part, part.props)) return null;
  const cleanupRef = react.useState<{ current?: () => void }>(() => ({}))[0];
  const rawRef = react.useCallback(
    (el: unknown) => {
      cleanupRef.current?.();
      cleanupRef.current = undefined;
      if (el === null) return;
      const detach = kernelRef(part, FRAMEWORK_HOST) as (node: unknown) => void;
      detach(el);
      cleanupRef.current = () => detach(null);
    },
    [part],
  );
  const props: Dict = { ref: rawRef };
  for (const [key, value] of Object.entries(kernelAttrs(part))) {
    if (value === undefined) continue;
    const [prop, mapped] = toReactAttr(key, value);
    props[prop] = mapped;
  }
  for (const [eventName, handler] of Object.entries(kernelHandlers(part))) {
    const prop = EVENT_PROPS[eventName];
    if (prop !== undefined) props[prop] = handler;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) {
      if (key.startsWith('aria-') || key === 'aria-controls') delete props[key];
      continue;
    }
    if (key.startsWith('on') && typeof value === 'function' && typeof props[key] === 'function') {
      const inner = props[key] as (event: unknown) => void;
      props[key] = (event: unknown) => {
        inner(event);
        (value as (event: unknown) => void)(event);
      };
    } else if (key === 'children') {
      continue;
    } else {
      props[key] = value;
    }
  }
  return children.length > 0 ? react.createElement(tag, props, ...children) : react.createElement(tag, props, extra.children);
}

function commitProps(part: Part, extra: Dict): void {
  const merged: Dict = { ...part.props };
  for (const [key, value] of Object.entries(extra)) {
    if (key.startsWith('on') || key === 'className' || key === 'class' || key === 'children') continue;
    merged[key] = value;
  }
  part.props = merged;
}

function iconSvg(h: H, kind: 'chevron', props: HostProps = {}): RenderNode {
  const size = typeof props.size === 'number' ? props.size : 14;
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.75,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
      focusable: 'false',
      className: typeof props.className === 'string' ? props.className : undefined,
    },
    [h('path', { key: 'p', d: 'm6 9 6 6 6-6' })],
  );
}

function createToggle(react: HostReact, kind: 'switch' | 'checkbox'): HostPrimitive {
  const factory = kind === 'switch' ? switchPrimitive : checkbox;
  const h: H = react.createElement.bind(react) as H;
  return (props: HostProps = {}) => {
    const onChange = props.onChange as ((next: boolean) => unknown) | undefined;
    const instance = useInstance(
      react,
      (uid, init) =>
        factory({
          id: uid,
          checked: props.checked === true,
          disabled: props.disabled === true,
          onCheckedChange: (checked: boolean) => (init.onCheckedChange as (v: boolean) => void)(checked),
        } as never) as unknown as PrimitiveInstance,
      { checked: props.checked === true, disabled: props.disabled === true, onCheckedChange: onChange },
    );
    const part = instance.part('root', { disabled: props.disabled === true });
    const className = kind === 'switch' ? 'dshws-switch' : 'dshws-checkbox';
    const elementId = typeof props.id === 'string' ? props.id : `${instance.id}-${kind}`;
    const describedBy = typeof props.describedBy === 'string' ? props.describedBy : undefined;
    return h(
      'div',
      { className: kind === 'switch' ? 'dshws-switch-row' : 'dshws-check-row' },
      partBindings(
        react,
        part,
        {
          id: elementId,
          className: joined(className, props.className),
          ...(props.showLabel === false ? { 'aria-label': props.label } : {}),
          ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        },
        'button',
      ),
      props.showLabel === false || props.label === undefined
        ? null
        : h('label', { htmlFor: elementId, className: 'dshws-check-label' }, props.label),
    );
  };
}

export function createReachPrimitives(react: HostReact): HostPrimitives {
  const h: H = react.createElement.bind(react) as H;
  const Switch = createToggle(react, 'switch');
  const Checkbox = createToggle(react, 'checkbox');
  const fieldFeedback = (baseId: string, invalid: boolean, errorText: unknown, hint: unknown): RenderNode => {
    const errorId = `${baseId}-error`;
    const hintId = `${baseId}-hint`;
    return invalid
      ? h('p', { id: errorId, role: 'alert', className: 'dshws-field-error' }, errorText)
      : hint
        ? h('p', { id: hintId, className: 'dshws-field-note' }, hint)
        : null;
  };
  function ChoiceItem({
    instance,
    option,
    disabled,
  }: {
    instance: PrimitiveInstance;
    option: { value: string; label: string };
    disabled: boolean;
  }) {
    const part = instance.part('root', { value: option.value, disabled });
    return partBindings(react, part, { className: 'dshws-segment' }, 'button', option.label);
  }
  const ChoiceGroup: HostPrimitive = (props: HostProps = {}) => {
    const items = Array.isArray(props.options) ? (props.options as Array<{ value: string; label: string }>) : [];
    const selected = String(props.value ?? items[0]?.value ?? '');
    const onChange = props.onChange as ((value: string) => unknown) | undefined;
    const instance = useInstance(
      react,
      (uid, init) =>
        radioGroup({
          id: uid,
          value: selected,
          disabled: props.disabled === true,
          onValueChange: (value: string | null) => {
            if (value !== null) (init.onValueChange as (next: string) => void)(value);
          },
        } as never) as unknown as PrimitiveInstance,
      { value: selected, disabled: props.disabled === true, onValueChange: onChange },
    );
    return partBindings(
      react,
      instance.part('group', {}),
      { className: 'dshws-segmented', 'aria-label': props.label },
      'div',
      ...items.map((option) => h(ChoiceItem, { key: option.value, instance, option, disabled: props.disabled === true })),
    );
  };

  function TabItem({
    instance,
    option,
    id,
    className,
  }: {
    instance: PrimitiveInstance;
    option: { value: string; label: string };
    id: string;
    className: string;
  }) {
    const part = instance.part('tab', { value: option.value });
    return partBindings(react, part, { id, 'aria-controls': undefined, className }, 'button', option.label);
  }

  const tabControl =
    (className: string): HostPrimitive =>
    (props: HostProps = {}) => {
      const options = Array.isArray(props.options) ? (props.options as Array<{ value: string; label: string }>) : [];
      const id = typeof props.id === 'string' ? props.id : 'reach-tabs';
      const selected = typeof props.value === 'string' ? props.value : options[0]?.value;
      const onChange = props.onChange as ((value: string) => unknown) | undefined;
      const instance = useInstance(
        react,
        (uid, init) =>
          tabs({
            id: uid,
            value: selected,
            onValueChange: (value: string | null) => {
              if (value !== null) (init.onValueChange as (next: string) => void)(value);
            },
          } as never) as unknown as PrimitiveInstance,
        { value: selected, onValueChange: onChange },
      );
      return h(
        'div',
        { className, role: 'tablist', 'aria-label': props.label as string | undefined },
        ...options.map((option) =>
          h(TabItem, {
            key: option.value,
            instance,
            option,
            id: `${id}-${option.value}`,
            className: className === 'dshws-segmented' ? 'dshws-segment' : 'dshws-tab',
          }),
        ),
      );
    };

  const ValueField: HostPrimitive = (props: HostProps = {}) => {
    const onEdit = props.onEdit as ((text: string) => unknown) | undefined;
    const text = String(props.text ?? '');
    const disabled = props.disabled === true;
    const instance = useInstance(
      react,
      (uid, init) =>
        input({
          id: uid,
          value: text,
          onValueChange: (value: string) => (init.onValueChange as (next: string) => void)(value),
        } as never) as unknown as PrimitiveInstance,
      { value: text, onValueChange: onEdit },
    );
    const invalid = props.invalid === true;
    const id = String(props.id ?? 'reach-input');
    const errorId = `${id}-error`;
    const hintId = props.hint ? `${id}-hint` : undefined;
    return h(
      'div',
      { className: 'dshws-value-box' },
      h('label', { htmlFor: props.id, className: 'dshws-field-label' }, props.label),
      partBindings(
        react,
        instance.part('root', {}),
        {
          id: props.id,
          type: 'text',
          inputMode: props.numeric === true ? 'decimal' : undefined,
          value: text,
          onChange: (event: { target?: { value?: unknown } }) => {
            const next = String(event.target?.value ?? '');
            if (next !== text) onEdit?.(next);
          },
          disabled,
          'aria-invalid': invalid ? 'true' : undefined,
          'aria-describedby': [invalid ? errorId : undefined, hintId].filter(Boolean).join(' ') || undefined,
          className: 'dshws-input',
        },
        'input',
      ),
      props.overridden === true
        ? h(
            'div',
            { className: 'dshws-value-row' },
            h('button', { type: 'button', className: 'dshws-undo', disabled, onClick: props.onReset }, props.resetLabel),
          )
        : null,
      fieldFeedback(id, invalid, props.invalidLabel, props.hint),
    );
  };

  const SecretField: HostPrimitive = (props: HostProps = {}) => {
    const id = `${String(props.id ?? 'reach-secret')}-input`;
    const onEdit = props.onEdit as ((text: string) => unknown) | undefined;
    const invalid = props.invalid === true;
    const errorId = `${id}-error`;
    const hintId = `${id}-hint`;
    return h(
      'div',
      { className: 'dshws-secret-box' },
      h('label', { htmlFor: id, className: 'dshws-field-label' }, props.label),
      h('input', {
        id,
        type: 'password',
        value: props.text ?? '',
        disabled: props.disabled === true,
        autoComplete: 'off',
        spellCheck: false,
        className: 'dshws-input',
        'aria-invalid': invalid ? 'true' : undefined,
        'aria-describedby': invalid ? errorId : props.hint ? hintId : undefined,
        onChange: (event: { target?: { value?: unknown } }) => onEdit?.(String(event.target?.value ?? '')),
      }),
      fieldFeedback(id, invalid, props.hint, props.hint),
      props.stateLabel ? h('span', { className: 'dshws-sr-only' }, props.stateLabel) : null,
    );
  };

  const Button: HostPrimitive = (props: HostProps = {}) => {
    const variant = typeof props.variant === 'string' ? props.variant : 'outline';
    const sizeClass = props.size === 'sm' ? 'dshws-button-sm' : undefined;
    return h(
      'button',
      {
        disabled: props.disabled === true,
        'aria-busy': props['aria-busy'],
        type: 'button',
        className: joined('dshws-button', `dshws-button-${variant}`, sizeClass, props.className),
        onClick: props.onClick,
      },
      props.children,
    );
  };

  const SettingsForm: HostPrimitive = (props: HostProps = {}) => {
    const state = (props.state ?? {}) as {
      writable?: boolean;
      dirty?: boolean;
      invalid?: boolean;
      saving?: boolean;
      failed?: string | null;
    };
    const labels = (props.labels ?? {}) as {
      readOnly?: string;
      save?: string;
      saving?: string;
      discard?: string;
    };
    const busy = state.saving === true;
    return h(
      'div',
      { className: 'dshws-form-shell' },
      state.writable === false && labels.readOnly ? h('p', { className: 'dshws-readonly', role: 'status' }, labels.readOnly) : null,
      props.children,
      h(
        'div',
        { className: 'dshws-form-actions' },
        state.failed
          ? h('p', { className: 'dshws-save-failure', role: 'alert', 'data-save-failure': true }, state.failed)
          : h('span', { className: 'dshws-form-spacer' }),
        h(
          'div',
          { className: 'dshws-form-buttons' },
          state.dirty === true
            ? h(Button, { variant: 'ghost', disabled: busy, onClick: props.onDiscard as () => void }, labels.discard ?? 'Discard')
            : null,
          h(
            Button,
            {
              variant: 'primary',
              disabled: busy || state.writable === false || state.dirty !== true || state.invalid === true,
              'aria-busy': busy ? 'true' : undefined,
              onClick: props.onSave as () => void,
            },
            busy ? labels.saving : labels.save,
          ),
        ),
      ),
    );
  };

  return {
    Button,
    Checkbox,
    ChoiceGroup,
    IconChevronDownOutlineRegular: (props: HostProps = {}) => iconSvg(h, 'chevron', props),
    SegmentedControl: tabControl('dshws-segmented'),
    SettingsForm,
    SettingsSecretField: SecretField,
    SettingsValueField: ValueField,
    StateDot: (props: HostProps = {}) => {
      return h('span', {
        'aria-hidden': 'true',
        'data-state': typeof props.state === 'string' ? props.state : 'idle',
        className: joined('dshws-state-dot', typeof props.state === 'string' ? `dshws-state-dot-${props.state}` : undefined),
      });
    },
    Switch,
  };
}

export function formatCallAnnotation(annotation: CallAnnotation, zh: boolean): string {
  const parts: string[] = [];
  if (annotation.searches !== undefined) {
    if (annotation.sources !== undefined && annotation.sources > 0) {
      parts.push(zh ? `${annotation.sources} 来源` : `${annotation.sources} sources`);
    }
    if (annotation.fetches !== undefined && annotation.fetches > 0) {
      if (annotation.statusCode !== undefined) parts.push(`HTTP ${annotation.statusCode}`);
      else if (annotation.blocked) parts.push(zh ? '已拦截' : 'Blocked');
      else if (annotation.outcome === 'failed') parts.push(zh ? '读取未成功' : 'Read failed');
    }
    if (annotation.cached) parts.push(zh ? '缓存' : 'Cached');
    const primary = annotation.providers.filter((name) => name !== 'provider' && name !== 'direct');
    if (primary.length > 0 && (annotation.searches ?? 0) > 0) parts.push(primary[0] as string);
    return parts.slice(0, 3).join(' · ');
  }
  if (annotation.outcome === 'failed') {
    if (annotation.statusCode !== undefined) return `HTTP ${annotation.statusCode}`;
    return annotation.blocked ? (zh ? '已拦截' : 'Blocked') : '';
  } else if (annotation.outcome === 'empty') parts.push(zh ? '无结果' : 'Empty');
  if (annotation.cached) parts.push(zh ? '缓存' : 'Cached');
  if (annotation.sources !== undefined) parts.push(zh ? `${annotation.sources} 来源` : `${annotation.sources} sources`);
  if (annotation.statusCode !== undefined) parts.push(`HTTP ${annotation.statusCode}`);
  const primary = annotation.providers.filter((name) => name !== 'provider' && name !== 'direct');
  if (primary.length > 0) parts.push(primary[0] as string);
  if (annotation.fallbacks > 0) parts.push(zh ? `回退 ${annotation.fallbacks}` : `${annotation.fallbacks} fallback`);
  return parts.slice(0, 3).join(' · ');
}
