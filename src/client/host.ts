export type HostModules = { react: HostReact };

export type HostRequire = <Name extends keyof HostModules>(id: Name) => HostModules[Name];

export type RenderNode = unknown;

export interface HostProps {
  readonly [name: string]: unknown;
  onChange?: (...args: never[]) => unknown;
  onClick?: (event: {
    currentTarget?: { getBoundingClientRect(): { bottom: number; top?: number; left: number; right: number } };
    stopPropagation(): void;
  }) => void;
  onClose?: () => void;
  onEdit?: (...args: never[]) => unknown;
  onReset?: () => void;
  onSelect?: (...args: never[]) => unknown;
  onToggle?: () => void;
}

export interface HostReact {
  createElement(type: unknown, props?: HostProps | null, ...children: RenderNode[]): RenderNode;
  useState<Value>(initial: Value | (() => Value)): [Value, (next: Value | ((previous: Value) => Value)) => void];
  useCallback<Callback>(callback: Callback, dependencies?: unknown[]): Callback;
  useEffect(effect: () => unknown, dependencies?: unknown[]): void;
  useRef?<Value>(initial: Value): { current: Value };
}

export type HostPrimitive = (props: HostProps) => RenderNode;
export type HostPrimitives = Record<
  | 'Button'
  | 'Checkbox'
  | 'ChoiceGroup'
  | 'Disclosure'
  | 'IconChevronDownOutlineRegular'
  | 'SegmentedControl'
  | 'SettingsForm'
  | 'SettingsSecretField'
  | 'SettingsValueField'
  | 'Switch',
  HostPrimitive
>;

export type ModuleLoader = { load(definition: { id: string; factory(require: HostRequire): unknown; [name: string]: unknown }): void };

declare global {
  interface Window {
    __ModuleLoader__: ModuleLoader;
  }
}

export type HostAnswer = { ok?: unknown; value?: Record<string, unknown>; [name: string]: unknown };

export type SettingsOperation = { op: 'set' | 'unset'; path: string[]; value?: unknown };

export type SettingsSnapshot = {
  status: string;
  value?: Record<string, unknown>;
  base: Record<string, unknown>;
  user: Record<string, unknown>;
  revision: number;
  writable: boolean;
};

export type ConfigForm = {
  getSnapshot(): SettingsSnapshot;
  subscribe(listener: () => void): () => void;
  mutate(operations: SettingsOperation[], expectedRevision?: number): Promise<boolean>;
};

export type LocaleText = (key: string, params?: Record<string, string | number | undefined>) => string;

export interface PluginCtx {
  effect(run: () => unknown, name?: string): () => void;
  on?(event: string, listener: (...args: never[]) => unknown): () => void;
  locale: {
    register(namespace: string, dictionaries: Record<string, unknown>): void;
    bind(namespace: string): LocaleText;
  };
  slots: {
    inject(name: string, register: () => void): void;
    register(spec: Record<string, unknown>, component: (props: Record<string, unknown>) => RenderNode): void;
  };
  remote: {
    credentials: {
      describe(refs: string[]): Promise<HostAnswer>;
      set(ref: string, value: string): Promise<HostAnswer>;
      unset(ref: string): Promise<HostAnswer>;
    };
  };
  configForms: {
    get(namespace: string): ConfigForm;
  };
}
