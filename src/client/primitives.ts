import type { Part } from '@ui-sdk/core';
import { switchPrimitive } from '@ui-sdk/core/switch';
import { checkbox } from '@ui-sdk/core/checkbox';
import { radioGroup } from '@ui-sdk/core/radio';
import { tabs } from '@ui-sdk/core/tabs';
import { attrs as kernelAttrs, handlers as kernelHandlers, present as kernelPresent, ref as kernelRef } from '@ui-sdk/core/renderer';
import type { HostProps, HostPrimitive, HostPrimitives, HostReact, RenderNode } from './host.ts';

type Dict = Record<string, unknown>;
type H = HostReact['createElement'];
type InstanceLike = {
  id: string;
  setOptions(next: never): void;
  subscribe(listener: () => void): () => void;
  destroy(): void;
  part(slot: never, props?: never): Part;
};
type FactoryOptions = {
  checked?: boolean;
  disabled?: boolean;
  value?: string;
  onValueChange?: (value: string) => void;
  onCheckedChange?: (checked: boolean) => void;
};
type Factory = (id: string, options: FactoryOptions) => InstanceLike;

const BOOLEAN_ATTRS = new Set(['disabled', 'hidden', 'required', 'readOnly', 'inert', 'multiple']);
const EVENT_PROPS: Dict = {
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
const FRAMEWORK_HOST = {
  by: 'framework',
  attaches: ['click', 'keydown', 'keyup', 'input', 'focus', 'blur', 'pointerdown', 'pointerenter', 'pointerleave'],
} as const;

function stringCallback(fn: HostProps['onChange']): ((value: string) => void) | undefined {
  return typeof fn === 'function' ? (value: string) => Reflect.apply(fn, undefined, [value]) : undefined;
}

function joined(...values: unknown[]): string | undefined {
  const text = values.filter((value): value is string => typeof value === 'string' && value.length > 0).join(' ');
  return text === '' ? undefined : text;
}

function toReactAttr(name: string, value: unknown): [string, unknown] {
  if (name === 'class') return ['className', value];
  if (name === 'for') return ['htmlFor', value];
  if (name === 'tabindex') return ['tabIndex', value];
  if (name.startsWith('aria-') && typeof value === 'string' && (value === 'true' || value === 'false')) return [name, value === 'true'];
  if (BOOLEAN_ATTRS.has(name)) return [name, value !== false && value !== undefined && value !== null];
  return [name, value];
}

function useInstance(react: HostReact, factory: Factory, options: FactoryOptions): InstanceLike {
  const [box] = react.useState(() => ({ current: options }));
  box.current = options;
  const [callbacks] = react.useState(() => ({
    onValueChange: (value: string) => box.current.onValueChange?.(value),
    onCheckedChange: (checked: boolean) => box.current.onCheckedChange?.(checked),
  }));
  const [instance] = react.useState(() => factory(`reach-${Math.random().toString(36).slice(2, 10)}`, { ...options, ...callbacks }));
  const [, bump] = react.useState(0);
  instance.setOptions({ ...options, ...callbacks, id: instance.id } as never);
  react.useEffect(() => instance.subscribe(() => bump((value) => value + 1)), [instance]);
  react.useEffect(() => () => instance.destroy(), [instance]);
  return instance;
}

function partBindings(react: HostReact, part: Part, extra: Dict, tag: string, ...children: RenderNode[]): RenderNode {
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
    if (typeof prop === 'string') props[prop] = handler;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) {
      if (key.startsWith('aria-')) delete props[key];
      continue;
    }
    if (key.startsWith('on') && typeof value === 'function' && typeof props[key] === 'function') {
      const inner = props[key] as (event: unknown) => void;
      props[key] = (event: unknown) => {
        inner(event);
        (value as (event: unknown) => void)(event);
      };
    } else if (key !== 'children') {
      props[key] = value;
    }
  }
  const authorRef = extra.ref as ((node: unknown) => void) | undefined;
  if (authorRef !== undefined) {
    const innerRef = props.ref as (node: unknown) => void;
    props.ref = (node: unknown) => {
      innerRef(node);
      authorRef(node);
    };
  }
  return children.length > 0 ? react.createElement(tag, props, ...children) : react.createElement(tag, props, extra.children);
}

function commitProps(part: Part, extra: Dict): void {
  const merged: Dict = { ...part.props };
  for (const [key, value] of Object.entries(extra)) {
    if (key.startsWith('on') || key === 'className' || key === 'class' || key === 'children' || key === 'ref') continue;
    merged[key] = value;
  }
  part.props = merged;
}

function iconSvg(h: H, props: HostProps = {}): RenderNode {
  const size = typeof props.size === 'number' ? props.size : 16;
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
    h('path', { d: 'm6 9 6 6 6-6' }),
  );
}

export function createReachPrimitives(react: HostReact): HostPrimitives {
  const h: H = react.createElement.bind(react) as H;
  const createToggle =
    (kind: 'switch' | 'checkbox'): HostPrimitive =>
    (props: HostProps = {}) => {
      const disabled = props.disabled === true;
      const factory: Factory = (uid, init) =>
        kind === 'switch'
          ? switchPrimitive({
              id: uid,
              checked: init.checked === true,
              disabled: init.disabled === true,
              onCheckedChange: (checked) => init.onCheckedChange?.(checked),
            })
          : checkbox({
              id: uid,
              checked: init.checked === true,
              disabled: init.disabled === true,
              onCheckedChange: (checked) => init.onCheckedChange?.(checked === true),
            });
      const instance = useInstance(react, factory, {
        checked: props.checked === true,
        disabled,
        onCheckedChange: props.onChange as ((checked: boolean) => void) | undefined,
      });
      const part = instance.part('root' as never, { disabled } as never);
      const elementId = typeof props.id === 'string' ? props.id : `${instance.id}-${kind}`;
      return h(
        'div',
        { className: kind === 'switch' ? 'dshws-switch-row' : 'dshws-check-row' },
        partBindings(
          react,
          part,
          {
            id: elementId,
            className: joined(kind === 'switch' ? 'dshws-switch' : 'dshws-checkbox', props.className),
            ...(props.showLabel === false ? { 'aria-label': props.label } : {}),
            ...(typeof props.describedBy === 'string' ? { 'aria-describedby': props.describedBy } : {}),
          },
          'button',
        ),
        props.showLabel === false || props.label === undefined
          ? null
          : h('label', { htmlFor: elementId, className: 'dshws-check-label' }, props.label),
      );
    };
  const Switch = createToggle('switch');
  const Checkbox = createToggle('checkbox');
  const fieldFeedback = (baseId: string, invalid: boolean, errorText: unknown, hint: unknown): RenderNode => {
    if (invalid) return h('p', { id: `${baseId}-error`, role: 'alert', className: 'dshws-field-error' }, errorText);
    return hint ? h('p', { id: `${baseId}-hint`, className: 'dshws-field-note' }, hint) : null;
  };
  const ChoiceItem = ({
    instance,
    option,
    disabled,
  }: {
    instance: InstanceLike;
    option: { value: string; label: string };
    disabled: boolean;
  }) =>
    partBindings(
      react,
      instance.part('root' as never, { value: option.value, disabled } as never),
      { className: 'dshws-segment' },
      'button',
      option.label,
    );
  const ChoiceGroup: HostPrimitive = (props: HostProps = {}) => {
    const items = Array.isArray(props.options) ? (props.options as Array<{ value: string; label: string }>) : [];
    const selected = String(props.value ?? items[0]?.value ?? '');
    const disabled = props.disabled === true;
    const instance = useInstance(
      react,
      (uid, init) =>
        radioGroup({
          id: uid,
          value: selected,
          disabled,
          onValueChange: (value) => {
            if (value !== null) init.onValueChange?.(value);
          },
        }),
      { value: selected, disabled, onValueChange: stringCallback(props.onChange) },
    );
    return partBindings(
      react,
      instance.part('group' as never, {} as never),
      { className: joined('dshws-segmented', props.className), 'aria-label': props.label },
      'div',
      ...items.map((option) => h(ChoiceItem, { key: option.value, instance, option, disabled })),
    );
  };
  const SegmentedControl: HostPrimitive = (props: HostProps = {}) => {
    const options = Array.isArray(props.options) ? (props.options as Array<{ value: string; label: string }>) : [];
    const id = typeof props.id === 'string' ? props.id : 'reach-tabs';
    const selected = typeof props.value === 'string' ? props.value : options[0]?.value;
    const disabled = props.disabled === true;
    const controls = typeof props.controls === 'string' ? props.controls : undefined;
    const instance = useInstance(
      react,
      (uid, init) =>
        tabs({
          id: uid,
          value: selected,
          onValueChange: (value) => {
            if (value !== null) init.onValueChange?.(value);
          },
        }),
      { value: selected, onValueChange: stringCallback(props.onChange) },
    );
    return partBindings(
      react,
      instance.part('list' as never, {} as never),
      { className: joined('dshws-segmented', props.className), 'aria-label': props.label },
      'div',
      ...options.map((option) =>
        partBindings(
          react,
          instance.part('tab' as never, { value: option.value, disabled } as never),
          {
            key: option.value,
            id: `${id}-${option.value}`,
            'aria-controls': controls ? `${controls}-${option.value}` : undefined,
            className: 'dshws-segment',
          },
          'button',
          option.label,
        ),
      ),
    );
  };
  const ValueField: HostPrimitive = (props: HostProps = {}) => {
    const text = String(props.text ?? '');
    const invalid = props.invalid === true;
    const id = String(props.id ?? 'reach-input');
    return h(
      'div',
      { className: 'dshws-value-box' },
      h('label', { htmlFor: id, className: 'dshws-field-label' }, props.label),
      h('input', {
        id,
        type: 'text',
        inputMode: props.numeric === true ? 'decimal' : undefined,
        value: text,
        disabled: props.disabled === true,
        'aria-invalid': invalid ? 'true' : undefined,
        'aria-describedby': invalid ? `${id}-error` : props.hint ? `${id}-hint` : undefined,
        className: props.numeric === true ? 'dshws-input dshws-input-number' : 'dshws-input',
        onChange: (event: { target?: { value?: unknown } }) =>
          (props.onEdit as ((value: string) => void) | undefined)?.(String(event.target?.value ?? '')),
      }),
      props.overridden === true
        ? h(
            'div',
            { className: 'dshws-value-row' },
            h(
              'button',
              { type: 'button', className: 'dshws-undo', disabled: props.disabled === true, onClick: props.onReset },
              props.resetLabel,
            ),
          )
        : null,
      fieldFeedback(id, invalid, props.invalidLabel, props.hint),
    );
  };
  const SecretField: HostPrimitive = (props: HostProps = {}) => {
    const id = `${String(props.id ?? 'reach-secret')}-input`;
    const invalid = props.invalid === true;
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
        'aria-describedby': invalid || props.hint ? `${id}-error` : undefined,
        onChange: (event: { target?: { value?: unknown } }) =>
          (props.onEdit as ((text: string) => void) | undefined)?.(String(event.target?.value ?? '')),
      }),
      fieldFeedback(id, invalid, props.hint, undefined),
      props.stateLabel ? h('span', { className: 'dshws-sr-only' }, props.stateLabel) : null,
    );
  };
  const Button: HostPrimitive = (props: HostProps = {}) => {
    const variant = typeof props.variant === 'string' ? props.variant : 'outline';
    const busy = props['aria-busy'] === true || props['aria-busy'] === 'true';
    return h(
      'button',
      {
        disabled: props.disabled === true,
        'aria-busy': busy ? 'true' : 'false',
        type: 'button',
        className: joined('dshws-button', `dshws-button-${variant}`, props.size === 'sm' ? 'dshws-button-sm' : undefined, props.className),
        onClick: props.onClick,
      },
      props.children,
    );
  };
  const Disclosure: HostPrimitive = (props: HostProps = {}) => {
    const open = props.open === true;
    const panelId = typeof props.panelId === 'string' ? props.panelId : 'reach-disclosure';
    return h(
      'div',
      {
        className: joined('dshws-disclosure', props.className),
        ...(props.attrs as Dict | undefined),
        'data-open': open ? 'true' : 'false',
      },
      h(
        'button',
        {
          type: 'button',
          className: 'dshws-disclosure-trigger',
          'aria-expanded': open ? 'true' : 'false',
          'aria-controls': panelId,
          ...((props.triggerAttrs as Dict | undefined) ?? {}),
          onClick: () => (props.onOpenChange as ((next: boolean) => void) | undefined)?.(!open),
        },
        props.trigger,
        iconSvg(h, { size: 16, className: 'dshws-chevron' }),
      ),
      h(
        'div',
        {
          id: panelId,
          className: 'dshws-disclosure-panel',
          'data-open': open ? 'true' : 'false',
          'aria-hidden': open ? undefined : 'true',
          inert: open ? undefined : true,
        },
        h('div', { className: 'dshws-disclosure-inner' }, props.children),
      ),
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
    const labels = (props.labels ?? {}) as { readOnly?: string; save?: string; saving?: string; discard?: string; unsavedChanges?: string };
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
          ? null
          : h('p', { className: 'dshws-form-feedback', role: 'status' }, state.dirty === true ? labels.unsavedChanges : ''),
        state.failed ? h('p', { className: 'dshws-save-failure', role: 'alert', 'data-save-failure': true }, state.failed) : null,
        h(
          'div',
          { className: 'dshws-form-buttons' },
          state.dirty === true
            ? h(Button, { variant: 'ghost', disabled: busy, onClick: props.onDiscard as () => void }, labels.discard)
            : null,
          h(
            Button,
            {
              variant: 'primary',
              disabled: busy || state.writable === false || state.dirty !== true || state.invalid === true,
              'aria-busy': busy,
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
    Disclosure,
    IconChevronDownOutlineRegular: (props: HostProps = {}) => iconSvg(h, props),
    SegmentedControl,
    SettingsForm,
    SettingsSecretField: SecretField,
    SettingsValueField: ValueField,
    Switch,
  };
}
