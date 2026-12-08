import { SETTINGS_SPEC } from '../settings.ts';

type HostModules = { react: HostReact; '@deepseek-ai/dsh-client-ui-primitives': HostPrimitives };

type HostRequire = <Name extends keyof HostModules>(id: Name) => HostModules[Name];

type RenderNode = unknown;

interface HostProps {
  readonly [name: string]: unknown;
  onChange?: (value: boolean) => void;
  onClick?: () => void;
  onClose?: () => void;
  onEdit?: (text: string) => void;
  onReset?: () => void;
  onSelect?: (id: string) => void;
  onToggle?: () => void;
}

interface HostReact {
  createElement(type: unknown, props?: HostProps | null, ...children: RenderNode[]): RenderNode;
  useState<Value>(initial: Value | (() => Value)): [Value, (next: Value | ((previous: Value) => Value)) => void];
  useCallback<Callback>(callback: Callback, dependencies?: unknown[]): Callback;
  useEffect(effect: () => unknown, dependencies?: unknown[]): void;
}

type HostPrimitive = (props: HostProps) => RenderNode;
type HostPrimitives = Record<
  | 'Button'
  | 'Checkbox'
  | 'DisclosureRow'
  | 'IconChevronDownOutlineRegular'
  | 'IconInfoOutlineRegular'
  | 'Menu'
  | 'SettingsForm'
  | 'SettingsSecretField'
  | 'SettingsValueField'
  | 'StateDot'
  | 'Switch'
  | 'Tooltip',
  HostPrimitive
>;

type ModuleLoader = { load(definition: { id: string; factory(require: HostRequire): unknown; [name: string]: unknown }): void };

declare global {
  interface Window {
    __ModuleLoader__: ModuleLoader;
  }
}

type HostAnswer = { ok?: unknown; value?: Record<string, unknown>; [name: string]: unknown };

interface SettingsRow {
  key: string;
  card: string;
  group: string | null;
  level: string;
  kind: string;
  control: string;
  options?: readonly string[];
  min?: number;
  max?: number;
  fold?: string;
}

interface BackendRow {
  id: string;
  logo: string;
  providers: string[];
  labelKey: string;
  descKey: string;
  toggleKey: string;
  refKey: string | null;
  needsKey: boolean;
  keyKind: string;
  quota?: boolean;
  canVerify: boolean;
  special: string | null;
  capability?: string;
}

type CardRow = { id: string; titleKey: string };

type PresetRow = { id: string; labelKey: string; noteKey: string; values: Record<string, unknown> };

type CapabilityCredential = { key: string; referenceField: string; keyless: boolean };

type KeyPlanWrite = { ref: string; value: string };

type PlannedWrite = { kind: 'set' | 'unset' | 'invalid'; value?: unknown; unknown?: string[]; reason?: 'integer' };

type SettingsOperation = { op: 'set' | 'unset'; path: string[]; value?: unknown };

type SettingsSnapshot = {
  status: string;
  value?: Record<string, unknown>;
  base: Record<string, unknown>;
  user: Record<string, unknown>;
  revision: number;
  writable: boolean;
};

type ConfigForm = {
  getSnapshot(): SettingsSnapshot;
  subscribe(listener: () => void): () => void;
  mutate(operations: SettingsOperation[], expectedRevision?: number): Promise<boolean>;
};

type DraftField = { value: unknown; draft: boolean; invalid: boolean; invalidReason?: 'integer'; unknown: string[]; stored: unknown };

type DraftShell = { available: boolean; writable: boolean; dirty: boolean; invalid: boolean; saving: boolean };

type KeyEdit = { text?: string; clear?: boolean };

type KeyState = { text: string; draft: boolean; clear: boolean; invalid: boolean };

type KeyPlan = { writes: KeyPlanWrite[]; clears: string[] };

type CredentialStatus = Record<string, { configured?: unknown }>;

interface Draft {
  subscribe(listener: () => void): () => void;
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
  undo(key: string): void;
  discard(): void;
  save(): Promise<'blocked' | 'clean' | 'saved' | 'refused' | 'unreachable'>;
}

type LocaleText = (key: string, params?: Record<string, string | number | undefined>) => string;

type MenuState = { items: Array<{ id: string; label: string }>; label: string; open: boolean; disabled?: boolean };

interface PluginCtx {
  effect(run: () => unknown, name?: string): () => void;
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

(() => {
  const splitKeyInput = (value: unknown) =>
    String(value ?? '')
      .split(/[\s,，]+/u)
      .filter((key) => key.length > 0);

  type KeyPlanResult = { status: 'saved'; saved: string[] } | { status: 'failed'; saved: string[]; failed: string };

  const applyKeyPlan = async (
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

  const MAX_KEY_REFS = 8;

  const HOST_PROBE_TIMEOUT_MS = 10_000;

  const hostPost = (path: string, payload: unknown) =>
    fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(HOST_PROBE_TIMEOUT_MS),
    });

  const humanizeVerifyError = (data: { code?: unknown; message?: unknown } | null | undefined) => {
    const code = typeof data?.code === 'string' ? data.code : '';
    const message = typeof data?.message === 'string' ? data.message : '';
    const raw = message.length > 0 ? message : code;
    const stripped = raw.replace(/^[A-Z][A-Z0-9_]*:\s*/u, '').trim();
    const status =
      (/\(\s*HTTP\s+(\d{3})\s*\)/iu.exec(stripped) ||
        /\bHTTP\s+(\d{3})\b/iu.exec(stripped) ||
        /(?:status|code)\s*[:=]?\s*(\d{3})\b/iu.exec(stripped) ||
        [])[1] ?? '';
    if (status === '401' || status === '403') return { key: 'verifyReasonAuth', params: { status } };
    if (status === '429') return { key: 'verifyReasonRateLimited', params: { status } };
    if (status.length === 3 && Number(status) >= 500) return { key: 'verifyReasonServer', params: { status } };
    return { text: stripped.replace(/^([^:]{2,60}):\s*\1:\s*/u, '$1: ') };
  };

  const keyRefsFor = (reference: string) => [
    reference,
    ...Array.from({ length: MAX_KEY_REFS - 1 }, (_, index) => `${reference}_${index + 2}`),
  ];

  const SETTINGS_UI: SettingsRow[] = [
    { key: 'searchMode', card: 'search', group: null, level: 'common', kind: 'enum', control: 'menu', options: ['fast', 'quality'] },
    { key: 'fetchMode', card: 'fetch', group: null, level: 'common', kind: 'enum', control: 'menu', options: ['fast', 'clean'] },
    { key: 'qualityMaxEngines', card: 'search', group: 'quality', level: 'advanced', kind: 'number', control: 'number', min: 1, max: 8 },
    { key: 'qualityExcludedProviders', card: 'search', group: 'quality', level: 'advanced', kind: 'order', control: 'text' },
    { key: 'fastPrimaryProvider', card: 'search', group: 'quality', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'fastMaxFallbacks', card: 'search', group: 'quality', level: 'advanced', kind: 'number', control: 'number', min: 0, max: 5 },
    { key: 'cleanExtractProviders', card: 'fetch', group: 'enrich', level: 'advanced', kind: 'order', control: 'text' },
    { key: 'intentRouting', card: 'search', group: null, level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'languageRouting', card: 'fetch', group: null, level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'fetchViaHostProxy', card: 'fetch', group: 'transport', level: 'advanced', kind: 'boolean', control: 'switch' },
    { key: 'officialDocsEnabled', card: 'search', group: null, level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'newsFreshnessEnabled', card: 'search', group: null, level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'chineseSearchOrder', card: 'routing', group: 'orders', level: 'advanced', kind: 'order', control: 'text' },
    { key: 'defaultSearchOrder', card: 'routing', group: 'orders', level: 'advanced', kind: 'order', control: 'text' },
    { key: 'fetchOrder', card: 'routing', group: 'orders', level: 'advanced', kind: 'order', control: 'text' },
    { key: 'cleanFetchOrder', card: 'routing', group: 'orders', level: 'advanced', kind: 'order', control: 'text' },
    { key: 'anysearchEnabled', card: 'backends', group: 'backend:anysearch', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'anysearchApiKeyEnv', card: 'backends', group: 'backend:anysearch', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'anysearchBaseURL', card: 'backends', group: 'backend:anysearch', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'anysearchSearchEnabled',
      card: 'backends',
      group: 'backend:anysearch',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'anysearchFetchEnabled',
      card: 'backends',
      group: 'backend:anysearch',
      fold: 'fetch',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'anysearchTag', card: 'backends', group: 'backend:anysearch', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'anysearchZone',
      card: 'backends',
      group: 'backend:anysearch',
      level: 'common',
      kind: 'enum',
      control: 'menu',
      options: ['auto', 'cn', 'intl'],
    },
    {
      key: 'anysearchCleanContent',
      card: 'backends',
      group: 'backend:anysearch',
      fold: 'fetch',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'keenableEnabled', card: 'backends', group: 'backend:keenable', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'keenableApiKeyEnv', card: 'backends', group: 'backend:keenable', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'keenableBaseURL', card: 'backends', group: 'backend:keenable', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'keenableSearchEnabled',
      card: 'backends',
      group: 'backend:keenable',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'keenableFetchEnabled',
      card: 'backends',
      group: 'backend:keenable',
      fold: 'fetch',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'exaEnabled', card: 'backends', group: 'backend:exa', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'exaApiKeyEnv', card: 'backends', group: 'backend:exa', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'exaBaseURL', card: 'backends', group: 'backend:exa', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'exaSearchEnabled',
      card: 'backends',
      group: 'backend:exa',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'exaFetchEnabled', card: 'backends', group: 'backend:exa', fold: 'fetch', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'bingEnabled', card: 'backends', group: 'backend:bing', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'bingBaseURL', card: 'backends', group: 'backend:bing', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'bingMarket', card: 'backends', group: 'backend:bing', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'githubEnabled', card: 'backends', group: 'backend:github', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'githubApiKeyEnv', card: 'backends', group: 'backend:github', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'githubBaseURL', card: 'backends', group: 'backend:github', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'githubSearchEnabled',
      card: 'backends',
      group: 'backend:github',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'githubFetchEnabled',
      card: 'backends',
      group: 'backend:github',
      fold: 'fetch',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'tavilyEnabled', card: 'backends', group: 'backend:tavily', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'tavilyApiKeyEnv', card: 'backends', group: 'backend:tavily', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'tavilyBaseURL', card: 'backends', group: 'backend:tavily', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'tavilySearchEnabled',
      card: 'backends',
      group: 'backend:tavily',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'tavilyFetchEnabled',
      card: 'backends',
      group: 'backend:tavily',
      fold: 'fetch',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'tavilyIncludeAnswer',
      card: 'backends',
      group: 'backend:tavily',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'firecrawlEnabled', card: 'backends', group: 'backend:firecrawl', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'firecrawlApiKeyEnv', card: 'backends', group: 'backend:firecrawl', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'firecrawlBaseURL', card: 'backends', group: 'backend:firecrawl', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'firecrawlSearchEnabled',
      card: 'backends',
      group: 'backend:firecrawl',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'firecrawlFetchEnabled',
      card: 'backends',
      group: 'backend:firecrawl',
      fold: 'fetch',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'crawl4aiEnabled', card: 'backends', group: 'backend:crawl4ai', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'crawl4aiApiKeyEnv', card: 'backends', group: 'backend:crawl4ai', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'crawl4aiBaseURL', card: 'backends', group: 'backend:crawl4ai', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'crawl4aiSearchEnabled',
      card: 'backends',
      group: 'backend:crawl4ai',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'crawl4aiFetchEnabled',
      card: 'backends',
      group: 'backend:crawl4ai',
      fold: 'fetch',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'zhihuEnabled', card: 'backends', group: 'backend:zhihu', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'zhihuApiKeyEnv', card: 'backends', group: 'backend:zhihu', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'zhihuBaseURL', card: 'backends', group: 'backend:zhihu', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'zhihuSearchEnabled',
      card: 'backends',
      group: 'backend:zhihu',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'zhihuSearchMode',
      card: 'backends',
      group: 'backend:zhihu',
      level: 'common',
      kind: 'enum',
      control: 'menu',
      options: ['global', 'site'],
    },
    {
      key: 'zhihuIncludeMetadata',
      card: 'backends',
      group: 'backend:zhihu',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    { key: 'httpEnabled', card: 'backends', group: 'backend:http', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'aihotEnabled', card: 'backends', group: 'backend:aihot', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'aihotBaseURL', card: 'backends', group: 'backend:aihot', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'xToolsEnabled', card: 'backends', group: 'backend:x', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'xToolsCookieRef', card: 'backends', group: 'backend:x', level: 'common', kind: 'string', control: 'text' },
    { key: 'bilibiliToolsEnabled', card: 'backends', group: 'backend:bilibili', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'bilibiliToolsCookieRef', card: 'backends', group: 'backend:bilibili', level: 'common', kind: 'string', control: 'text' },
    { key: 'xhsToolsEnabled', card: 'backends', group: 'backend:xhs', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'xhsToolsCookieRef', card: 'backends', group: 'backend:xhs', level: 'common', kind: 'string', control: 'text' },
    { key: 'siliconflowEnabled', card: 'backends', group: 'backend:siliconflow', level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'siliconflowApiKeyEnv', card: 'backends', group: 'backend:siliconflow', level: 'advanced', kind: 'string', control: 'text' },
    { key: 'siliconflowBaseURL', card: 'backends', group: 'backend:siliconflow', level: 'advanced', kind: 'string', control: 'text' },
    {
      key: 'siliconflowEmbeddingsEnabled',
      card: 'backends',
      group: 'backend:siliconflow',
      fold: 'search',
      level: 'common',
      kind: 'boolean',
      control: 'switch',
    },
    {
      key: 'siliconflowEmbeddingModel',
      card: 'backends',
      group: 'backend:siliconflow',
      level: 'advanced',
      kind: 'string',
      control: 'text',
    },
    {
      key: 'semanticDedupThreshold',
      card: 'search',
      group: 'quality',
      level: 'advanced',
      kind: 'number',
      control: 'number',
      min: 0,
      max: 1,
    },
    { key: 'enrichEnabled', card: 'fetch', group: null, level: 'common', kind: 'boolean', control: 'switch' },
    { key: 'enrichTopN', card: 'fetch', group: 'enrich', level: 'advanced', kind: 'number', control: 'number', min: 0, max: 10 },
    { key: 'enrichSummaryMinChars', card: 'fetch', group: 'enrich', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'enrichSummaryMaxChars', card: 'fetch', group: 'enrich', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'requestTimeoutMs', card: 'routing', group: 'limits', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'maxFetchChars', card: 'routing', group: 'limits', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'maxSnippetChars', card: 'routing', group: 'limits', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'minDirectHtmlChars', card: 'routing', group: 'limits', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'searchCacheTtlMs', card: 'routing', group: 'limits', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'searchCacheMaxEntries', card: 'routing', group: 'limits', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'fetchCacheTtlMs', card: 'routing', group: 'limits', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'fetchCacheMaxEntries', card: 'routing', group: 'limits', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    {
      key: 'fallbackFailureClasses',
      card: 'routing',
      group: 'fallback',
      level: 'advanced',
      kind: 'failure-classes',
      control: 'checkgroup',
      options: ['quota', 'auth', 'bot-wall', 'transient', 'invalid-response', 'unknown'],
    },
    { key: 'breakerFailureThreshold', card: 'routing', group: 'fallback', level: 'advanced', kind: 'number', control: 'number', min: 1 },
    { key: 'breakerCooldownMs', card: 'routing', group: 'fallback', level: 'advanced', kind: 'number', control: 'number', min: 1 },
  ];

  const CAPABILITY_CREDENTIALS: CapabilityCredential[] = [
    { key: 'siliconflowEmbeddingsEnabled', referenceField: 'siliconflowApiKeyEnv', keyless: false },
    { key: 'officialDocsEnabled', referenceField: 'tavilyApiKeyEnv', keyless: true },
    { key: 'newsFreshnessEnabled', referenceField: 'tavilyApiKeyEnv', keyless: true },
  ];

  const PRESETS: PresetRow[] = [
    {
      id: 'easy',
      labelKey: 'presetEasy',
      noteKey: 'presetEasyNote',
      values: {
        anysearchEnabled: true,
        keenableEnabled: true,
        exaEnabled: false,
        bingEnabled: true,
        githubEnabled: true,
        tavilyEnabled: false,
        firecrawlEnabled: false,
        zhihuEnabled: false,
        aihotEnabled: true,
        httpEnabled: true,
        xToolsEnabled: false,
        siliconflowEnabled: false,
        siliconflowEmbeddingsEnabled: false,
        crawl4aiEnabled: false,
      },
    },
    {
      id: 'balanced',
      labelKey: 'presetBalanced',
      noteKey: 'presetBalancedNote',
      values: {
        anysearchEnabled: true,
        keenableEnabled: true,
        exaEnabled: false,
        bingEnabled: true,
        githubEnabled: true,
        tavilyEnabled: true,
        firecrawlEnabled: true,
        zhihuEnabled: false,
        aihotEnabled: true,
        httpEnabled: true,
        xToolsEnabled: false,
        siliconflowEnabled: true,
        siliconflowEmbeddingsEnabled: true,
        crawl4aiEnabled: false,
      },
    },
    {
      id: 'full',
      labelKey: 'presetFull',
      noteKey: 'presetFullNote',
      values: {
        anysearchEnabled: true,
        keenableEnabled: true,
        exaEnabled: true,
        bingEnabled: true,
        githubEnabled: true,
        tavilyEnabled: true,
        firecrawlEnabled: true,
        zhihuEnabled: true,
        aihotEnabled: true,
        httpEnabled: true,
        xToolsEnabled: true,
        siliconflowEnabled: true,
        siliconflowEmbeddingsEnabled: true,
        crawl4aiEnabled: true,
      },
    },
  ];

  const SETTINGS_STYLE = `/* Settings page: host settings cards, one status line per card, fields as 13px
 * rows. Colors ride semantic alias tokens only; neutral strokes are 0.5px. */

.dshws-page {
  --dshws-savebar: 73px;
  --dshws-panel-foot: 48px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding-bottom: var(--dshws-savebar);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}

.dshws-card {
  display: flex;
  flex-direction: column;
  padding: 16px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: light-dark(var(--dsw-alias-settings-card-fill), var(--dsw-alias-bg-layer-1));
}

.dshws-card + .dshws-card {
  margin-top: 16px;
}

.dshws-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}

.dshws-card-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.dshws-fold-head {
  margin: -8px;
}

.dshws-fold-toggle {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  min-height: 24px;
  padding: 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: none;
  font: inherit;
  text-align: left;
  color: inherit;
  cursor: pointer;
}

.dshws-fold-toggle:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dshws-fold-title {
  flex: none;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}

.dshws-fold-toggle .dshws-card-status {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.dshws-fold-count {
  flex: none;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.dshws-fold-toggle .dshws-chevron {
  flex: none;
  align-self: center;
  color: var(--dsw-alias-label-tertiary);
}

.dshws-fold[data-open='true'] .dshws-chevron {
  transform: rotate(180deg);
}

.dshws-presets {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}

.dshws-preset {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg);
  cursor: pointer;
}

.dshws-preset-radio {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.dshws-preset-name {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

.dshws-preset-note {
  font-size: 13px;
  line-height: 1.5;
  word-break: keep-all;
  color: var(--dsw-alias-label-secondary);
}

.dshws-preset:has(.dshws-preset-radio:checked) {
  border-color: var(--dsw-alias-label-primary);
}

.dshws-preset:has(.dshws-preset-radio:checked) .dshws-preset-name::before {
  content: '';
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 6px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-label-primary);
  vertical-align: middle;
}

.dshws-preset:has(.dshws-preset-radio:focus-visible) {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dshws-preset-now {
  margin: 12px 0 0;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.dshws-card-body {
  display: flex;
  flex-direction: column;
  margin-top: 8px;
}

.dshws-card-body[hidden] {
  display: none;
}

.dshws-card-body > * + * {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.dshws-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 8px;
  margin: 0 -8px;
  border-radius: var(--dsw-radius-sm);
  transition: background-color 120ms ease;
}

.dshws-row-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dshws-title-row {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.dshws-row-title {
  margin: 0;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

.dshws-help {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-xs);
  background: none;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.dshws-help::after {
  content: '';
  position: absolute;
  inset: -10px;
}

.dshws-chevron {
  transition: opacity 100ms ease;
}

.dshws-help:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

@media (hover: hover) {
  .dshws-help:hover {
    color: var(--dsw-alias-label-secondary);
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .dshws-fold-toggle:hover,
  .dshws-preset:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .dshws-row:hover,
  .dshws-backend-head:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.dshws-row-control {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.dshws-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 0;
}

.dshws-value {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.dshws-value-block {
  gap: 0;
  padding: 0;
}

.dshws-value-head {
  margin-bottom: 0;
}

.dshws-value-block label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.dshws-value-control > div {
  padding-top: 0;
}

.dshws-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
}

.dshws-key-slot {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 0;
}

.dshws-key-slot > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}

.dshws-key-slot-saved {
  align-items: center;
}

.dshws-key-saved {
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

.dshws-key-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.dshws-key-unsaved {
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.dshws-backend-row {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.dshws-backend-head {
  align-items: center;
  gap: 12px;
}

.dshws-backend-main {
  flex: 1 1 auto;
  min-width: 0;
}

.dshws-backend-main .dshws-backend-name {
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

/* 16px is 1.2x the 13px name, which is the icon-to-text ratio the host rows use. The mark is
 * identification, not decoration: it takes the primary label colour so a monochrome mark reads
 * black on light and white on dark, which is the only colour GitHub, X and Tavily publish. */
.dshws-backend-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.dshws-backend-logo {
  display: inline-flex;
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--dsw-alias-label-primary);
}

.dshws-backend-logo svg {
  display: block;
  width: 100%;
  height: 100%;
}

/* The host disclosure row is 24px tall on its own; the name row is the only way into one
 * backend's settings, so it takes the 32px clickable height the other rows on this page use. */
.dshws-backend-disclosure [data-disclosure-row] {
  align-items: center;
  min-height: 32px;
}

.dshws-group .dshws-group-name {
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
}

.dshws-backend-desc {
  margin: 0;
  padding: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.dshws-backend-switch {
  flex: none;
}

.dshws-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 8px;
  font-size: 13px;
  white-space: nowrap;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.dshws-status-warning {
  color: var(--dsw-alias-label-primary);
}

.dshws-status-success {
  color: var(--dsw-alias-label-primary);
}

.dshws-row-status {
  margin-left: 0;
  align-self: flex-start;
}

/* The host's ::after keeps 60% of the box, so the graphic is one flat state colour: green is
 * 2.28:1 on the white card and the idle neutral 1.48:1, both under the 3:1 floor for a graphic
 * that carries state. A one-pixel ring outside the core derives a darker edge from the same
 * state token (idle takes the tertiary label step), so the core keeps its size and hue and the
 * edge carries the contrast: 4.14:1 and 3.71:1 light, 8.55:1 and 7.36:1 dark. */
.dshws-status [data-state='done']::after {
  outline: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 70%, var(--dsw-alias-label-primary));
}

.dshws-status [data-state='idle']::after {
  outline: 1px solid var(--dsw-alias-label-tertiary);
}

.dshws-backend-body,
.dshws-group-body {
  display: flex;
  flex-direction: column;
  margin: 0 0 12px;
  padding: 4px 16px;
  border: 0.5px solid;
  border-radius: var(--dsw-radius-lg);
  border-color: var(--dsw-alias-border-l2);
  background: light-dark(var(--dsw-alias-bg-module-platform), var(--dsw-alias-settings-card-fill));
}

.dshws-backend-body {
  padding-top: 0;
}

.dshws-backend-body[hidden],
.dshws-group-body[hidden] {
  display: none;
}

.dshws-backend-body > * + *,
.dshws-group-body > * + * {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.dshws-group {
  display: flex;
  flex-direction: column;
  padding: 6px 0;
}

.dshws-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px 0;
}

.dshws-note {
  margin: 0;
  padding: 12px 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

/* The host error token is red-600 light, 4.16:1 on the backend body fill and 4.50:1 on the
 * card, short of 4.5 for 13px text, and the host aliases no darker error text. Mixing 12% of
 * the primary label into it reaches 5.09:1 and 5.51:1 light, and lifts dark from 4.24:1 to
 * 4.79:1 on the body, without a literal colour and without a second palette. */
.dshws-note-error {
  color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 88%, var(--dsw-alias-label-primary));
}

.dshws-page-note {
  margin: 0;
  padding: 24px 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}

/* The host form frame renders its own save row and offers no slot for it, so the page pins
 * that row to the bottom of the viewport: the save and its refusal stay reachable at any
 * scroll offset instead of sitting three screens down. The --dshws-savebar custom property is
 * every pixel the pinned row takes: its 57px border box plus the 16px margin above it. The
 * page pads by that so the last row always scrolls clear of the pinned row. */
.dshws-page > div > :last-child:has(> button) {
  position: sticky;
  /* The host panel's own scroll body ends 48px above its bottom edge (the pageBody padding in
   * the plugin manager's stylesheet); pinned at 0 the row hangs inside that band and covers the
   * head of whichever card is under it. The negative offset puts it on the edge. */
  bottom: calc(-1 * var(--dshws-panel-foot));
  z-index: 1;
  justify-content: flex-end;
  margin: 16px 0 0;
  padding: 12px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: light-dark(var(--dsw-alias-settings-card-fill), var(--dsw-alias-bg-layer-2));
}

@media (prefers-reduced-motion: reduce) {
  .dshws-page *,
  .dshws-page *::before,
  .dshws-page *::after {
    transition: none;
    animation: none;
  }
}

@media (max-width: 767px) {
  .dshws-preset {
    padding: 8px;
  }

  .dshws-fold-toggle {
    flex-wrap: wrap;
  }

  .dshws-backend-head {
    gap: 8px;
  }

  .dshws-status {
    white-space: normal;
  }

  .dshws-group-body {
    padding-left: 12px;
    padding-right: 12px;
  }
}
`;

  const LOGOS = {
    anysearch:
      '<svg viewBox="0 0 48 48"><image width="48" height="48" href="data:image/png;base64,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"/></svg>',
    keenable:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><circle cx="5.6" cy="8" r="4.1"/><circle cx="10.4" cy="8" r="4.1"/><path d="M1.5 8h13"/></svg>',
    exa: '<svg viewBox="0 0 214 204" fill="none" style="color:light-dark(#1840ED,#FFFFFF)"><path fill="currentColor" fill-rule="evenodd" d="M124.1 4.6L124.2 4.5L207.3 136.4L207.2 136.4L214 147.1L214 147.1L205.5 171.3L192.6 175.8V175.9L113.8 203.4L113.8 203.4L112.1 204H101.9L100.3 203.4V203.4L21.4 175.9V175.9L8.5 171.3L0 147.1L6.8 136.4L6.8 136.4L84.2 13.6H84.2L89.9 4.5L89.9 4.6L92.8 0H121.2L124.1 4.6ZM108.4 134.4C107.6 134.4 106.5 134.4 105.4 134.5L40.9 157V162.1L105.2 184.6H108.8L173.2 162.1V157L108.4 134.4ZM116.7 37.5V116.7L180.3 139L183.4 135.1L121.1 36.3L116.7 37.5ZM30.6 135L33.8 139L97.3 116.8V37.5L92.9 36.3L30.6 135Z"/></svg>',
    bing: '<svg viewBox="0 0 48 48"><image width="48" height="48" href="data:image/png;base64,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"/></svg>',
    github:
      '<svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>',
    tavily:
      '<svg viewBox="0 0 55 55" fill="none"><path fill="currentColor" fill-rule="evenodd" d="M38.8 0C44.5 0 47.3 9.2e-05 49.5 1.1C51.4 2.1 52.9 3.6 53.9 5.5C55 7.7 55 10.5 55 16.2V38.8C55 44.5 55 47.3 53.9 49.5C52.9 51.4 51.4 52.9 49.5 53.9C47.3 55 44.5 55 38.8 55H16.2C10.5 55 7.7 55 5.5 53.9C3.6 52.9 2.1 51.4 1.1 49.5C0 47.3 0 44.5 0 38.8V16.2C0 10.5 0 7.7 1.1 5.5C2.1 3.6 3.6 2.1 5.5 1.1C7.7 8.9e-05 10.5 0 16.2 0H38.8ZM23.4 30.4C23.1 30.4 22.8 30.5 22.5 30.6C22.2 30.7 22 30.9 21.8 31.1L17.5 35.4L16.3 34.3C15.5 33.4 14 33.8 13.7 35L12.1 42.3C12 42.6 12.1 42.8 12.1 43.1C12.2 43.3 12.3 43.5 12.5 43.7L12.5 43.7C12.7 43.9 12.9 44 13.2 44.1C13.4 44.2 13.7 44.2 13.9 44.1L21.2 42.5C22.4 42.2 22.8 40.8 21.9 39.9L20.8 38.8L25.1 34.4C25.5 34 25.8 33.4 25.8 32.8C25.8 32.2 25.5 31.6 25.1 31.2L25 31.1L25 31.1L25 31.1C24.8 30.9 24.5 30.7 24.3 30.6C24 30.5 23.7 30.4 23.4 30.4ZM39 27.7C38 27 36.7 27.8 36.7 29V30.6H27.4C27.7 31.2 27.9 31.9 27.9 32.6C27.9 33.6 27.5 34.6 26.9 35.3L36.7 35.3L36.7 36.9C36.7 38.1 38 38.9 39 38.2L45.3 34.2C45.8 33.9 46 33.4 46 32.9C46 32.5 45.8 32 45.3 31.7L39 27.7ZM23.6 10.2C23.4 10.2 23.1 10.3 22.9 10.4C22.7 10.5 22.5 10.7 22.3 10.9L18.3 17.3H18.3C17.7 18.3 18.4 19.6 19.6 19.6H21.3V29C21.9 28.5 22.7 28.3 23.6 28.3C24.5 28.3 25.3 28.5 26 29V19.6H27.6C28.8 19.6 29.5 18.3 28.9 17.3L24.9 10.9C24.6 10.5 24.1 10.2 23.6 10.2Z"/></svg>',
    firecrawl:
      '<svg viewBox="0 0 200 284" fill="none"><path fill="#FA5D19" d="M166.9 90.8C155.8 94.1 147.5 101.5 141.4 109.5C140.1 111.3 137.3 110 137.9 107.8C149.5 59.8 134.1 19.9 86 0.2C83.6 -0.8 81 1.4 81.7 4C103.6 91.8 11.5 84.4 23.2 184C23.4 185.7 21.4 186.9 20 185.9C15.7 182.8 10.8 176.2 7.5 171.6C6.5 170.3 4.4 170.7 3.9 172.3C1.3 181.9 0 191 0 200C0 235 18 265.8 45.2 283.6C46.8 284.6 48.8 283.2 48.2 281.4C46.8 276.7 46.1 271.7 46 266.6C46 263.5 46.2 260.2 46.7 257.2C47.8 249.7 50.4 242.5 54.8 236C69.9 213.3 100.2 191.5 95.4 161.7C95 159.9 97.3 158.6 98.7 159.9C120 179.4 124.2 205.6 120.7 229.1C120.4 231.1 123 232.2 124.2 230.6C127.5 226.5 131.5 222.9 135.8 220.2C136.9 219.6 138.3 220.1 138.7 221.3C141.2 228.3 144.7 234.9 148.1 241.5C152.2 249.4 154.3 258.4 154 268C153.8 272.6 153 277.1 151.7 281.4C151.2 283.2 153.2 284.7 154.8 283.7C182 265.8 200 235 200 200C200 187.8 197.9 175.9 193.8 164.7C185.4 141.2 164 123.6 169.4 93.1C169.6 91.6 168.3 90.4 166.9 90.8Z"/></svg>',
    zhihu:
      '<svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M5.721 0C2.251 0 0 2.25 0 5.719V18.28C0 21.751 2.252 24 5.721 24h12.56C21.751 24 24 21.75 24 18.281V5.72C24 2.249 21.75 0 18.281 0zm1.964 4.078c-.271.73-.5 1.434-.68 2.11h4.587c.545-.006.445 1.168.445 1.171H9.384a58.104 58.104 0 01-.112 3.797h2.712c.388.023.393 1.251.393 1.266H9.183a9.223 9.223 0 01-.408 2.102l.757-.604c.452.456 1.512 1.712 1.906 2.177.473.681.063 2.081.063 2.081l-2.794-3.382c-.653 2.518-1.845 3.607-1.845 3.607-.523.468-1.58.82-2.64.516 2.218-1.73 3.44-3.917 3.667-6.497H4.491c0-.015.197-1.243.806-1.266h2.71c.024-.32.086-3.254.086-3.797H6.598c-.136.406-.158.447-.268.753-.594 1.095-1.603 1.122-1.907 1.155.906-1.821 1.416-3.6 1.591-4.064.425-1.124 1.671-1.125 1.671-1.125zM13.078 6h6.377v11.33h-2.573l-2.184 1.373-.401-1.373h-1.219zm1.313 1.219v8.86h.623l.263.937 1.455-.938h1.456v-8.86z"/></svg>',
    aihot:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><circle cx="8" cy="8" r="1.7" fill="currentColor" stroke="none"/><path d="M5 11a4.7 4.7 0 0 1 0-6"/><path d="M11 5a4.7 4.7 0 0 1 0 6"/></svg>',
    crawl4ai:
      '<svg viewBox="0 0 300 300" fill="none"><path d="m255.7 50.2c1.3.1 2-.1 3 .7 1 .8 1.1 1.7 1 2.9-.2 1.4-1.3 2.3-2.2 3.3-.3.3-.5.7-.8 1-.6.7-1.2 1.4-1.8 2.1-1 1.1-1.9 2.3-2.9 3.4-2 2.5-4 4.8-6.1 7.2-1.9 2.3-3.9 4.6-5.8 7-1.3 1.6-2.6 3.1-4 4.7-1.2 1.4-2.4 2.9-3.7 4.3-.4.5-.8 1-1.2 1.5-1.2 1.4-2.5 2.9-3.7 4.4-1.6 2-3.3 4-5 5.9-1.6 1.9-3.2 3.8-4.7 5.7-.8 1-1.6 1.9-2.3 2.8-1 1.1-1.9 2.2-2.8 3.3-1.4 1.8-2.8 3.4-4.2 5.1-2 2.2-3.8 4.5-5.7 6.7-1.4 1.7-2.8 3.4-4.3 5.1-1.6 1.9-3.2 3.8-4.8 5.8-.8 1-1.8 2.1-2.7 3.2-.8 1-1.6 2-2.5 3-.8 1-1.7 2.1-2.6 3.1-4.4 5.1-5.7 6.1-5.6 9.1 0 2.2 2 3.9 3.5 5.6 0 0 2.7 3.1 4 4.7 1.3 1.7 2.6 3.3 4 4.8.8 1.1 1.7 2.1 2.6 3.2 1 1.2 2 2.4 3.1 3.6 1.2 1.5 2.5 3 3.7 4.5.7.9 1.5 1.8 2.3 2.7 1.2 1.4 2.4 2.9 3.5 4.3.8.9 1.6 1.8 2.3 2.7 1.2 1.5 2.4 2.9 3.6 4.3.8 1 1.5 1.9 2.3 2.8 1.2 1.4 2.4 2.8 3.6 4.3.7.9 1.5 1.8 2.2 2.7 1.3 1.4 2.4 2.9 3.6 4.3.9 1.1 1.8 2.2 2.7 3.2.9 1 1.7 2 2.5 3 1 1.3 2.1 2.5 3.1 3.7 1.3 1.5 2.5 3 3.7 4.5.8.9 1.6 1.8 2.3 2.7 1 1.2 2 2.3 2.9 3.5 1 1.2 2.1 2.5 3.1 3.7 1.3 1.4 2.5 2.9 3.8 4.4.6.8 1.2 1.5 1.8 2.2 1.6 1.9 3.1 3.7 4.5 5.6.5.6.9 1.1 1.4 1.6 1 1.3 1.3 2.1 1.3 3.7-.3 1-.6 1.4-1.4 2.1-.9.2-1.9.2-2.9.2-.4 0-.4 0-.9 0-.9 0-1.9 0-2.9 0-.7 0-1.3 0-2 0-1.5 0-2.9 0-4.3 0-1.8 0-3.7 0-5.5 0-1.4 0-2.8 0-4.2 0-.7 0-1.3 0-2 0-1 0-1.9 0-2.8 0-.5 0-.5 0-.9 0-3.2-.1-5.9-1.2-8.2-3.4-2-2.2-3.9-4.5-5.8-6.8-.7-.9-1.4-1.8-2.2-2.7-.1-.2-.3-.3-.4-.5-.4-.5-.8-1-1.2-1.4-1.8-2.1-3.5-4.2-5.2-6.3-.8-.9-1.6-1.8-2.3-2.7-1.2-1.3-2.3-2.7-3.4-4.1-.8-1-1.7-2.1-2.6-3.1-1.1-1.3-2.1-2.5-3.1-3.8-.8-.9-1.6-1.9-2.4-2.8-.9-1.1-1.8-2.2-2.7-3.3-1-1.2-1.9-2.4-3-3.5-1.1-1.4-2.3-2.8-3.4-4.2-2.3-2.9-4.6-5.7-7-8.5-1.1-1.2-2.2-2.5-3.2-3.8-.8-.9-1.6-1.8-2.3-2.7-1.2-1.4-2.4-2.9-3.6-4.3-.9-1.1-1.8-2.2-2.7-3.2-.8-1-1.7-2-2.5-3.1-1.1-1.4-2.3-2.8-3.5-4.2-.7-.8-.8-.8-2.1-2.4-1.7-2.2-2-3.6-4.4-3.6-1.4 0-2.5 0-3.7.9-1.1 1.2-2.1 2.4-3 3.6-.8 1-1.6 1.9-2.3 2.8-1.2 1.4-2.4 2.8-3.6 4.2-1 1.3-2.1 2.6-3.2 3.9-.9 1.1-1.8 2.2-2.7 3.3-1.7 2.1-3.4 4.1-5.1 6.2-1.3 1.5-2.5 3-3.8 4.5-.4.5-.8 1-1.2 1.5-.8 1-1.5 1.9-2.3 2.9-1.6 2-3.3 4-5 6-1.3 1.5-2.5 3-3.8 4.6-1.5 1.8-3.1 3.7-4.6 5.6-.9 1-1.7 2-2.5 3-1.1 1.4-2.3 2.7-3.4 4-.8 1-1.7 2-2.5 3-1.1 1.4-2.2 2.7-3.3 4-.9 1-1.7 2-2.5 3-1.2 1.4-2.3 2.8-3.5 4.1-1.2 1.4-2.3 2.8-3.5 4.2-6.7 8.2-6.7 8.2-11.4 8.9-.9 0-1.9.1-2.8.1-.5 0-.5 0-.9 0-1 0-1.9 0-2.8 0-.5 0-.5 0-1 0-1.7 0-3.4 0-5.2 0-1.7 0-3.5 0-5.3 0-1.3 0-2.7 0-4 0-.7 0-1.4 0-2 0-.9 0-1.8 0-2.7 0-.3 0-.6 0-.9.1-1.5-.1-1.7-.1-2.3-.5-.3-.2-.5-.4-.7-.7-.4-.7-.5-1.5-.5-2.4.1-.3.1-.5.2-.8.9-1.7 2.3-3.1 3.6-4.5 1-1.2 2-2.4 2.9-3.7 1.1-1.4 2.3-2.8 3.5-4.1.8-.9 1.5-1.8 2.3-2.8 1.2-1.6 2.5-3.2 3.9-4.7.9-1 1.7-2.1 2.6-3.1 1.3-1.6 2.6-3.1 3.9-4.7 1.3-1.4 2.5-2.9 3.7-4.3.4-.5.8-1 1.3-1.5 1.2-1.5 2.4-2.9 3.6-4.4 1.3-1.5 2.5-3 3.8-4.4 1.1-1.3 2.3-2.7 3.4-4 .7-1 1.5-1.9 2.4-2.9 1.1-1.3 2.2-2.7 3.3-4.1 1.3-1.7 2.7-3.3 4.1-4.9 1.1-1.2 2.1-2.5 3.1-3.8.7-.8 1.5-1.7 2.2-2.5 1.1-1.4 2.2-2.7 3.3-4.1 1.1-1.4 2.2-2.7 3.3-4 .9-1 1.7-2 2.5-3 .8-.9 1.6-1.9 2.4-2.8.9-1.1 1.9-2.3 2.9-3.5 1-1.2 2.5-2.9 3.1-3.6 0-.1 5.9-5.8 5.9-9.2 0-2.4-2.9-5.4-4.9-7.6-.7-.8-1.4-1.7-2.1-2.5-.2-.2-.3-.3-.4-.5-.9-1-1.7-1.9-2.5-2.9-1-1.3-2-2.5-3.1-3.7-1.2-1.5-2.5-3-3.7-4.5-.7-.9-1.5-1.8-2.3-2.7-1.2-1.4-2.4-2.8-3.5-4.3-.8-.9-1.6-1.8-2.3-2.7-1.2-1.4-2.4-2.9-3.6-4.3-.8-.9-1.5-1.8-2.3-2.8-1.2-1.4-2.4-2.8-3.6-4.3-.7-.9-1.5-1.8-2.2-2.7-1.3-1.4-2.4-2.8-3.6-4.3-.9-1.1-1.8-2.1-2.7-3.2-.9-1-1.7-2-2.5-3-1.3-1.6-2.6-3.2-4-4.7-1.8-2.1-3.6-4.3-5.4-6.4-1.3-1.6-2.6-3.2-4-4.7-1.8-2.2-3.6-4.3-5.4-6.5-1.4-1.7-2.9-3.5-4.4-5.2-6.3-7.3-6.3-7.3-9.2-11-.6-.6-.5-.5-1.1-1.1-.6-.6-.7-1.4-.8-2.3.1-1.2.4-1.7 1.3-2.5 1-.5 2.2-.4 3.3-.4.3 0 .6 0 .8 0 1 0 1.9 0 2.9 0 .6 0 1.2 0 1.9 0 1.4 0 2.7 0 4.1 0 1.7 0 3.5 0 5.2 0 1.4 0 2.7 0 4 0 .7 0 1.3 0 2 0 .9 0 1.8 0 2.7 0 .2 0 .5 0 .8 0 3.6 0 6.3 1.3 8.9 3.8 1.5 1.6 2.9 3.4 4.3 5.1.8 1 1.7 2 2.6 3.1 1.3 1.5 2.6 3 3.9 4.6 1.7 2 3.4 4 5.1 6 1.7 1.9 3.3 3.7 4.8 5.7 1 1.2 2 2.3 3.1 3.5 1.4 1.7 2.8 3.3 4.2 5 .5.5.9 1 1.3 1.5 1.2 1.4 2.4 2.9 3.6 4.4 1.4 1.7 2.8 3.3 4.2 4.9 1.1 1.2 2.1 2.4 3.2 3.7.9 1.1 1.9 2.1 2.8 3.2 1.5 1.7 2.9 3.4 4.3 5.1.8 1 1.5 1.8 2.3 2.7 1 1.2 1.9 2.4 2.9 3.5 1.3 1.6 2.6 3.2 4 4.7 1.8 2.2 3.6 4.3 5.3 6.5 1.6 1.8 3.2 3.7 4.8 5.5.4.4.7.9 1.1 1.3 1.2 1.4 2 2.5 4 2.6 1.8 0 2.9-1.2 4-2.5 1.1-1.3 2.2-2.6 3.2-3.8.9-1.2 1.9-2.3 2.9-3.5.9-1 1.8-2.1 2.7-3.2 1-1.3 2.1-2.5 3.2-3.7.7-.8 1.3-1.5 1.9-2.3 1.6-1.9 3.2-3.7 4.8-5.5 1.2-1.4 2.3-2.8 3.5-4.2.5-.5.9-1 1.4-1.5 1.3-1.6 2.6-3.1 3.9-4.7 1.4-1.8 2.9-3.5 4.4-5.2.7-.8 1.4-1.7 2.2-2.6.9-1 1.8-2 2.7-3.1 1.3-1.5 2.6-3 3.9-4.6 1.4-1.8 2.9-3.5 4.4-5.2.7-.9 1.4-1.7 2.2-2.6.9-1 1.7-2.1 2.6-3.1 1.4-1.5 2.7-3.1 3.9-4.6 1.1-1.3 2.2-2.6 3.3-3.9 1.3-1.5 2.6-3 3.9-4.6 1.1-1.4 2.3-2.7 3.4-4.1.5-.5.9-1 1.4-1.6.3-.3.6-.7.9-1.1.2-.2.2-.2.4-.5 1.3-1.5 2.7-3 4.5-3.8.2-.1.4-.2.6-.3 1-.4 1.9-.5 3-.6.2 0 .5 0 .8 0 .4 0 .4 0 .8 0 .3 0 .6 0 .9 0 .9 0 1.9 0 2.8 0 .5 0 .5 0 1 0 1.7 0 3.5 0 5.2 0 1.8 0 3.6 0 5.4 0 1.3 0 2.7 0 4.1 0 .6 0 1.3 0 2 0 .9 0 1.8 0 2.7 0 .4-.1.4-.1.8-.1zm13.6 48.5c1.8-.3 3.6-.8 4.3 1.3 0 1.3-.3 1.7-1.1 2.7-.2.2-.2.2-.4.5-.4.5-.8 1-1.2 1.6-1 1.2-2.1 2.5-3 3.8-1.4 1.7-2.7 3.4-4.1 5.1-1.1 1.3-2.1 2.6-3.2 3.9-1.2 1.7-2.5 3.3-3.9 4.9-1 1.3-2.1 2.6-3.1 3.9-2.2 2.9-4.5 5.7-6.8 8.5-1.6 2-3.2 3.9-4.7 5.8-.7.9-1.4 1.8-2.1 2.6-.2.3-.3.5-.5.7-.4.4-.7.8-1 1.2-1.6 1.8-3.5 3.9-3.5 6 0 1.4 3.8 6.5 3.9 6.5.3.5.7.9 1.1 1.3.4.5.8 1 1.2 1.5 1.2 1.4 2.4 2.8 3.5 4.2.4.5.8 1 1.2 1.5.5.6 1 1.2 1.5 1.8.8 1 1.7 2.1 2.6 3.2.8 1 1.6 2 2.4 3 1 1.3 2.1 2.6 3.1 3.8 1 1.1 1.9 2.2 2.8 3.4.9 1.1 1.8 2.2 2.7 3.3 1.4 1.7 2.8 3.4 4.2 5.2.9 1.1 1.8 2.2 2.7 3.3 1.9 2.3 5.1 5.2 5.8 8.1-.1.9-.1.9-.6 1.6-1.1.7-1.1.7-3.3.4-.4-.1-.7-.2-1-.3-.5-.1-1.1-.2-1.7-.3-.8-.2-1.6-.4-2.4-.6-.2 0-.4-.1-.7-.1-1.6-.4-3.3-.8-5-1.1-.5-.1-1-.2-1.5-.3-.8-.2-1.5-.3-2.3-.5-.7-.1-1.4-.3-2.1-.4-.2 0-.5-.1-.7-.1-1.8-.4-3.3-1-4.6-2.4-.9-1.3-1.9-2.5-3-3.7-.8-1.1-1.7-2.1-2.6-3.2-.9-1.1-1.9-2.3-2.8-3.5-1.4-1.5-2.7-3.2-4-4.8-1.1-1.3-2.2-2.6-3.3-3.9-1-1.2-2-2.3-2.9-3.6-.8-1-1.7-2.1-2.6-3.1-.8-1-1.6-1.9-2.3-2.8-1.1-1.3-2.1-2.6-3.2-3.8-1.1-1.3-2.1-2.6-3.2-3.9-.6-.8-1.3-1.6-1.9-2.4-.7-.8-1.4-1.6-2.1-2.4-.1-.2-.3-.3-.4-.5-1.1-1.3-2.1-2.5-2.3-4.3 0-1.8.3-2.5 4.2-7 .7-.8 1.3-1.5 2-2.3 1.1-1.4 2.2-2.7 3.3-4.1.7-.9 1.5-1.7 2.2-2.6 1.2-1.5 2.3-2.9 3.5-4.3 1-1.1 2-2.3 3-3.5.9-1.1 1.8-2.2 2.7-3.3.8-.9 1.5-1.8 2.3-2.8 1.1-1.3 2.2-2.7 3.4-4 1.2-1.4 2.4-2.8 3.6-4.3.9-1.1 1.8-2.2 2.7-3.3 1.1-1.2 2.1-2.4 3.1-3.7 1.1-1.4 2.2-2.6 4-3.3.5-.1.5-.1 1.1-.2.6-.1 1.2-.3 1.9-.4.4-.1.8-.2 1.3-.3 1.3-.3 2.6-.6 3.9-.9.9-.2 1.8-.4 2.7-.6.3-.1.3-.1.7-.1 1.1-.3 2.2-.5 3.3-.8.3-.1.3-.1.6-.1.5-.2.9-.3 1.4-.4.4-.1.8-.2 1.2-.3zm-242.9 1.3c.6-2.1 2.5-1.7 4.3-1.3.4 0 .8.1 1.2.3.4.1.9.2 1.3.3.3.1.3.1.7.1 1.1.3 2.2.6 3.3.8.3.1.3.1.7.1.9.2 1.7.4 2.6.6 1.3.3 2.7.6 4 .9.4.1.8.2 1.3.3.6.1 1.2.3 1.9.4.5.1.5.1 1.1.3 1.8.6 2.8 1.8 4 3.3 1 1.2 2 2.4 3 3.6 1 1.1 1.9 2.2 2.8 3.3 1.1 1.5 2.3 2.9 3.6 4.3 1.1 1.3 2.2 2.7 3.4 4.1.7.9 1.5 1.8 2.2 2.7 1 1.1 1.9 2.2 2.8 3.3.9 1.2 1.9 2.4 2.9 3.6 1.2 1.3 2.4 2.8 3.5 4.2.8.9 1.5 1.8 2.2 2.6 1.2 1.4 2.3 2.7 3.4 4.1.6.8 1.3 1.5 1.9 2.3 4 4.5 4.3 5.2 4.2 7-.1 1.8-1.1 3-2.3 4.4-.1.1-.2.3-.3.4-.7.8-1.4 1.6-2.1 2.5-.7.7-1.3 1.5-2 2.3-1 1.3-2.1 2.6-3.2 3.9-1 1.2-2.1 2.5-3.1 3.8-.8.9-1.6 1.9-2.3 2.8-.9 1-1.8 2.1-2.6 3.2-1 1.2-2 2.4-3 3.5-1.1 1.3-2.1 2.6-3.2 3.9-1.3 1.7-2.7 3.3-4 4.9-1 1.1-1.9 2.3-2.9 3.5-.8 1-1.7 2.1-2.6 3.1-1 1.2-2 2.5-3 3.7-1.3 1.5-2.7 2-4.6 2.4-.2 0-.4.1-.6.1-.8.2-1.5.3-2.2.4-.7.2-1.5.3-2.2.5-.5.1-1.1.2-1.6.3-1.6.3-3.3.7-5 1.1-.2 0-.4.1-.6.1-.9.2-1.7.4-2.5.6-.6.1-1.1.2-1.7.4-.3 0-.6.1-.9.2-2.3.4-2.3.4-3.4-.3-.4-.8-.4-.8-.5-1.6.7-3 3.9-5.9 5.8-8.2.9-1 1.8-2.1 2.6-3.3 1.4-1.7 2.8-3.5 4.3-5.2.9-1.1 1.8-2.2 2.7-3.3.8-1.1 1.8-2.2 2.7-3.3 1.1-1.3 2.1-2.6 3.1-3.9.8-1 1.6-2 2.4-3 .9-1 1.8-2.1 2.7-3.2.5-.6 1-1.2 1.5-1.8.3-.5.7-1 1.1-1.5 1.2-1.4 2.3-2.8 3.5-4.2.4-.5.9-1 1.3-1.4.3-.5.7-.9 1.1-1.4 0 0 3.8-5.1 3.8-6.4 0-2.2-1.9-4.3-3.4-6.1-.4-.4-.7-.8-1-1.2-.2-.2-.4-.4-.5-.6-.8-.9-1.4-1.8-2.1-2.7-1.5-1.9-3.1-3.8-4.7-5.7-2.3-2.9-4.6-5.7-6.9-8.5-1-1.4-2-2.6-3.1-3.9-1.3-1.7-2.6-3.3-3.9-4.9-1-1.4-2.1-2.7-3.1-3.9-1.4-1.7-2.8-3.5-4.1-5.2-1-1.3-2-2.6-3-3.8-.5-.5-.9-1.1-1.3-1.6-.2-.2-.2-.2-.4-.5-.7-1-1-1.4-1-2.6z" fill="currentColor"/></svg>',
    http: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><circle cx="4" cy="12" r="2"/><circle cx="12" cy="4" r="2"/><path d="M5.4 10.6l5.2-5.2"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z"/></svg>',
    bilibili:
      '<svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M6.6 2.4 9.9 5.4h4.2l3.3-3 1.2 1.2-2.3 2.3h1.5A3.2 3.2 0 0 1 21 9.1v8.6a3.2 3.2 0 0 1-3.2 3.2H6.2A3.2 3.2 0 0 1 3 17.7V9.1a3.2 3.2 0 0 1 3.2-3.2h1.5L5.4 3.6l1.2-1.2Zm-.4 5.6a1.6 1.6 0 0 0-1.6 1.6v8a1.6 1.6 0 0 0 1.6 1.6h11.6a1.6 1.6 0 0 0 1.6-1.6v-8a1.6 1.6 0 0 0-1.6-1.6H6.2Zm2 2.4 3.2 2.4-3.2 2.4V10.4Zm4.6 4.4h3.4v1.6h-3.4v-1.6Z"/></svg>',
    xhs: '<svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" fill-rule="evenodd" d="M8 2.6h8a5.4 5.4 0 0 1 5.4 5.4v8a5.4 5.4 0 0 1-5.4 5.4H8a5.4 5.4 0 0 1-5.4-5.4V8A5.4 5.4 0 0 1 8 2.6Zm.4 3.2a2.6 2.6 0 0 0-2.6 2.6v7.2a2.6 2.6 0 0 0 2.6 2.6h7.2a2.6 2.6 0 0 0 2.6-2.6V8.4a2.6 2.6 0 0 0-2.6-2.6H8.4Zm1.3 4.4h4.6v1.5H9.7V10.2Zm0 3.4h4.6v1.5H9.7v-1.5Z"/></svg>',
    siliconflow:
      '<svg viewBox="0 0 16 16" fill="none"><rect width="16" height="16" rx="1.2" fill="#6E29F5"/><path fill="#FFFFFF" transform="translate(2.5 5.4) scale(.0773)" d="M161.1 22H99.2c-3.4 0-6.2 2.8-6.2 6.2v18.5c0 3.4-2.8 6.2-6.2 6.2H31.2c-3.4 0-6.2 2.8-6.2 6.2v24.7c0 3.4 2.8 6.2 6.2 6.2h61.8c3.4 0 6.2-2.8 6.2-6.2V65.3c0-3.4 2.8-6.2 6.2-6.2h55.7c3.4 0 6.2-2.8 6.2-6.2V28.2c0-3.4-2.8-6.2-6.2-6.2Z"/></svg>',
  };

  const BACKENDS: BackendRow[] = [
    {
      id: 'anysearch',
      logo: LOGOS.anysearch,
      providers: ['anysearch'],
      labelKey: 'backendAnysearch',
      descKey: 'backendAnysearchDesc',
      toggleKey: 'anysearchEnabled',
      refKey: 'anysearchApiKeyEnv',
      needsKey: true,
      keyKind: 'optional',
      quota: false,
      canVerify: true,
      special: 'zone',
    },
    {
      id: 'keenable',
      logo: LOGOS.keenable,
      providers: ['keenable'],
      labelKey: 'backendKeenable',
      descKey: 'backendKeenableDesc',
      toggleKey: 'keenableEnabled',
      refKey: 'keenableApiKeyEnv',
      needsKey: true,
      keyKind: 'optional',
      quota: true,
      canVerify: true,
      special: null,
    },
    {
      id: 'exa',
      logo: LOGOS.exa,
      providers: ['exa'],
      labelKey: 'backendExa',
      descKey: 'backendExaDesc',
      toggleKey: 'exaEnabled',
      refKey: 'exaApiKeyEnv',
      needsKey: true,
      keyKind: 'required',
      quota: false,
      canVerify: true,
      special: null,
    },
    {
      id: 'bing',
      logo: LOGOS.bing,
      providers: ['bing'],
      labelKey: 'backendBing',
      descKey: 'backendBingDesc',
      toggleKey: 'bingEnabled',
      refKey: null,
      needsKey: false,
      keyKind: 'none',
      quota: false,
      canVerify: true,
      special: null,
    },
    {
      id: 'github',
      logo: LOGOS.github,
      providers: ['github'],
      labelKey: 'backendGithub',
      descKey: 'backendGithubDesc',
      toggleKey: 'githubEnabled',
      refKey: 'githubApiKeyEnv',
      needsKey: true,
      keyKind: 'optional',
      quota: true,
      canVerify: true,
      special: null,
    },
    {
      id: 'tavily',
      logo: LOGOS.tavily,
      providers: ['tavily'],
      labelKey: 'backendTavily',
      descKey: 'backendTavilyDesc',
      toggleKey: 'tavilyEnabled',
      refKey: 'tavilyApiKeyEnv',
      needsKey: true,
      keyKind: 'optional',
      quota: true,
      canVerify: true,
      special: null,
    },
    {
      id: 'firecrawl',
      logo: LOGOS.firecrawl,
      providers: ['firecrawl'],
      labelKey: 'backendFirecrawl',
      descKey: 'backendFirecrawlDesc',
      toggleKey: 'firecrawlEnabled',
      refKey: 'firecrawlApiKeyEnv',
      needsKey: true,
      keyKind: 'optional',
      quota: true,
      canVerify: true,
      special: null,
    },
    {
      id: 'crawl4ai',
      logo: LOGOS.crawl4ai,
      providers: ['crawl4ai'],
      labelKey: 'backendCrawl4ai',
      descKey: 'backendCrawl4aiDesc',
      toggleKey: 'crawl4aiEnabled',
      refKey: 'crawl4aiApiKeyEnv',
      needsKey: true,
      keyKind: 'required',
      quota: true,
      canVerify: true,
      special: null,
    },
    {
      id: 'zhihu',
      logo: LOGOS.zhihu,
      providers: ['zhihu', 'zhihu-site'],
      labelKey: 'backendZhihu',
      descKey: 'backendZhihuDesc',
      toggleKey: 'zhihuEnabled',
      refKey: 'zhihuApiKeyEnv',
      needsKey: true,
      keyKind: 'required',
      quota: true,
      canVerify: true,
      special: 'searchMode',
    },
    {
      id: 'aihot',
      logo: LOGOS.aihot,
      providers: ['aihot'],
      labelKey: 'backendAihot',
      descKey: 'backendAihotDesc',
      toggleKey: 'aihotEnabled',
      refKey: null,
      needsKey: false,
      keyKind: 'none',
      quota: false,
      canVerify: true,
      special: null,
    },
    {
      id: 'http',
      logo: LOGOS.http,
      providers: ['http'],
      labelKey: 'backendHttp',
      descKey: 'backendHttpDesc',
      toggleKey: 'httpEnabled',
      refKey: null,
      needsKey: false,
      keyKind: 'none',
      quota: false,
      canVerify: true,
      capability: 'fetch',
      special: null,
    },
    {
      id: 'x',
      logo: LOGOS.x,
      providers: ['x'],
      labelKey: 'backendX',
      descKey: 'backendXDesc',
      toggleKey: 'xToolsEnabled',
      refKey: 'xToolsCookieRef',
      needsKey: true,
      keyKind: 'required',
      quota: false,
      canVerify: true,
      special: 'cookie',
    },
    {
      id: 'bilibili',
      logo: LOGOS.bilibili,
      providers: ['bilibili'],
      labelKey: 'backendBilibili',
      descKey: 'backendBilibiliDesc',
      toggleKey: 'bilibiliToolsEnabled',
      refKey: 'bilibiliToolsCookieRef',
      needsKey: true,
      keyKind: 'required',
      canVerify: true,
      special: 'cookie',
    },
    {
      id: 'xhs',
      logo: LOGOS.xhs,
      providers: ['xhs'],
      labelKey: 'backendXhs',
      descKey: 'backendXhsDesc',
      toggleKey: 'xhsToolsEnabled',
      refKey: 'xhsToolsCookieRef',
      needsKey: true,
      keyKind: 'required',
      canVerify: true,
      special: 'cookie',
    },
    {
      id: 'siliconflow',
      logo: LOGOS.siliconflow,
      providers: [],
      labelKey: 'backendSiliconflow',
      descKey: 'backendSiliconflowDesc',
      toggleKey: 'siliconflowEnabled',
      refKey: 'siliconflowApiKeyEnv',
      needsKey: true,
      keyKind: 'required',
      quota: true,
      canVerify: false,
      special: 'models',
    },
  ];

  const PROVIDER_IDS = BACKENDS.flatMap((backend) => backend.providers);

  const CARDS: CardRow[] = [
    { id: 'backends', titleKey: 'cardBackends' },
    { id: 'search', titleKey: 'cardSearch' },
    { id: 'fetch', titleKey: 'cardFetch' },
    { id: 'routing', titleKey: 'cardRouting' },
  ];

  window.__ModuleLoader__.load({
    id: '@qikairo7/dsh-reach',
    splitKeyInput,
    applyKeyPlan,
    humanizeVerifyError,
    SETTINGS_UI,
    PRESETS,
    BACKENDS,
    PROVIDER_IDS,
    CARDS,
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      const UI = require('@deepseek-ai/dsh-client-ui-primitives');
      const NS = 'dshWebSearchSettings';
      const PACKAGE = '@qikairo7/dsh-reach';
      const SETTINGS_NS = 'web-search-router';

      const ROWS_BY_KEY = new Map(SETTINGS_UI.map((row) => [row.key, row]));

      const capital = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
      const fieldLabelKey = (key: string) => `f${capital(key)}`;
      const fieldHintKey = (key: string) => `h${capital(key)}`;
      const optionLabelKey = (value: string) => `opt${capital(value)}`;
      const failureClassKey = (value: string) => `fc${value.split('-').map(capital).join('')}`;
      const groupTitleKey = (group: string) => `group${capital(group)}`;

      const en = {
        loading: 'Loading settings…',
        unavailable: 'The host does not serve this plugin\u2019s settings right now.',
        credentialsFailed: 'The credential status could not be read, so the key badges may be stale.',
        readOnly: 'This deployment stores settings read-only.',
        save: 'Save',
        saving: 'Saving…',
        saveFailed: 'The host refused the save. Nothing was written; check the values and try again.',
        saveConflict: 'The settings changed elsewhere, so the save was refused. Your edits are still here; save again to apply them.',
        saveKeysFailed: 'The settings saved, but the key did not. Try the key again.',
        saveUnreachable: 'Could not reach the host. Check the network and try again.',
        cardSearch: 'Search',
        cardFetch: 'Fetch',
        cardBackends: 'Backends and credentials',
        cardRouting: 'Routing order and fallback',
        statusMode: '{mode} mode',
        presetTitle: 'Search quality',
        presetEasy: 'Easy',
        presetBalanced: 'Balanced',
        presetFull: 'Full',
        presetCustom: 'Customised',
        presetFactory: 'Factory default',
        presetEasyNote: 'Free backends only',
        presetBalancedNote: 'Free backends plus anonymous allowances',
        presetFullNote: 'Every backend, a few keys needed',
        presetKeysNone: 'no keys to fill',
        presetKeysOne: '1 key to fill',
        presetKeysMany: '{count} keys to fill',
        presetNow: 'In force: {name} · {backends} backends · {keys}',
        statusFlag: '{name} {state}',
        stateOn: 'on',
        stateOff: 'off',
        capabilityMissingKey: 'No key, so this does not run',
        capabilityBlockedSummary: '{count} not running without a key',
        summaryCapabilities: '{count} capabilities',
        summaryParameters: '{count} parameters',
        statusRoutingRole: 'order from the language route',
        statusRoutingTable: 'order from the order tables',
        statusRoutingCounts: 'search {search} · fetch {fetch}',
        statusBackendsKeys: ' · {keys}',
        statusBackends: '{total} backends · {enabled} enabled',
        groupQuality: 'Quality parameters',
        groupEnrich: 'Evidence enrichment parameters',
        groupOrders: 'Order tables',
        groupLimits: 'Limits and caches',
        groupFallback: 'Fallback and breaker',
        groupTransport: 'Transport',
        optFast: 'Fast',
        optQuality: 'Quality',
        optClean: 'Clean',
        optAuto: 'Auto',
        optCn: 'China',
        optIntl: 'International',
        optGlobal: 'Whole site',
        optSite: 'Site only',
        backendAnysearch: 'AnySearch',
        backendAnysearchDesc: 'Free search and fetch pool.',
        backendKeenable: 'Keenable',
        backendKeenableDesc: 'Free pool with a monthly quota.',
        backendExa: 'Exa',
        backendExaDesc: 'Neural search with its own reader.',
        backendBing: 'Bing',
        backendBingDesc: 'The keyless search floor.',
        backendGithub: 'GitHub',
        backendGithubDesc: 'Code and issue search through the official API.',
        backendTavily: 'Tavily',
        backendTavilyDesc:
          'Paid search fallback, also used for the docs and news supplements. Without a key it uses the official keyless route, rate-limited by IP.',
        backendFirecrawl: 'Firecrawl',
        backendFirecrawlDesc: 'Paid fetch fallback. Without a key it uses the official keyless route, rate-limited by IP.',
        backendCrawl4ai: 'Crawl4AI',
        backendCrawl4aiDesc:
          'Paid search and scrape fallback with a real Chrome and residential proxies. Needs a key; it leaves the chain automatically without one.',
        backendZhihu: 'Zhihu',
        backendZhihuDesc: 'Chinese community search.',
        backendAihot: 'AIHOT',
        backendAihotDesc: 'AI news source.',
        backendHttp: 'Direct HTTP',
        backendHttpDesc: 'Fetches a URL without an extractor.',
        backendX: 'X search',
        backendXDesc: 'Read-only post search.',
        backendBilibili: 'Bilibili',
        backendBilibiliDesc: 'Read-only video search.',
        backendXhs: 'Xiaohongshu',
        backendXhsDesc: 'Read-only note search.',
        backendSiliconflow: 'SiliconFlow',
        backendSiliconflowDesc: 'BGE embeddings. Not a search backend.',
        fSearchMode: 'Search mode',
        hSearchMode: 'Quality merges free sources, sorts them, and enriches the top five. Fast walks one backend at a time.',
        fFetchMode: 'Fetch mode',
        hFetchMode: 'Fast prefers a direct HTTP fetch. Clean prefers the extraction engines.',
        fQualityMaxEngines: 'Parallel engines',
        hQualityMaxEngines: 'How many engines quality mode queries at once (1-8).',
        fQualityExcludedProviders: 'Excluded from quality',
        hQualityExcludedProviders: 'Comma-separated backend ids such as tavily,firecrawl. Empty excludes nothing.',
        fFastPrimaryProvider: 'Fast primary backend',
        hFastPrimaryProvider:
          'Backend id, for example keenable. Empty follows the role table order, or the default order with intent routing off.',
        fFastMaxFallbacks: 'Fast fallbacks',
        hFastMaxFallbacks: 'How many more backends to try after the first one fails (0-5); the default 5 walks the whole fast prefix.',
        fCleanExtractProviders: 'Clean extraction engines',
        hCleanExtractProviders: 'Comma-separated backend ids, in preference order.',
        fIntentRouting: 'Intent routing',
        hIntentRouting: 'Use the role-table order when a technical, news or Chinese-community route matches.',
        fLanguageRouting: 'Language routing',
        hLanguageRouting: 'Detect the query language and pass it to Tavily and AnySearch.',
        fOfficialDocsEnabled: 'Official docs supplement',
        hOfficialDocsEnabled: 'Run one restricted search when no official domain was hit.',
        fNewsFreshnessEnabled: 'News freshness supplement',
        hNewsFreshnessEnabled: 'Run one news search when free results are too old.',
        fChineseSearchOrder: 'Chinese query order',
        hChineseSearchOrder: 'Used for Han-character queries in fast mode with intent routing off; with it on, the role table decides.',
        fDefaultSearchOrder: 'Default search order',
        hDefaultSearchOrder: 'Used for other queries in fast mode with intent routing off; with it on, the role table decides.',
        fFetchOrder: 'Fast fetch order',
        hFetchOrder: 'Comma-separated backend ids, in fallback order.',
        fCleanFetchOrder: 'Clean fetch order',
        hCleanFetchOrder: 'Comma-separated backend ids, in fallback order.',
        fAnysearchEnabled: 'Enable AnySearch',
        hAnysearchEnabled: 'Free pool that serves both search and fetch.',
        fAnysearchApiKeyEnv: 'Credential reference',
        hAnysearchApiKeyEnv: 'For example ANYSEARCH_API_KEY. The key itself goes in the key boxes below.',
        fAnysearchBaseURL: 'API base URL',
        hAnysearchBaseURL: 'Empty uses the default endpoint.',
        fAnysearchSearchEnabled: 'AnySearch search',
        hAnysearchSearchEnabled: 'Off removes it from search routing.',
        fAnysearchFetchEnabled: 'AnySearch fetch',
        hAnysearchFetchEnabled: 'Off removes it from fetch routing.',
        fAnysearchTag: 'Vertical tag',
        hAnysearchTag: 'Empty runs a general search.',
        fAnysearchZone: 'Search zone',
        hAnysearchZone: 'Auto lets the service decide; the other two pin the region.',
        fAnysearchCleanContent: 'Clean content',
        hAnysearchCleanContent: 'Whether a fetch cleans the returned body.',
        fKeenableEnabled: 'Enable Keenable',
        hKeenableEnabled: 'Free pool with its own monthly quota.',
        fKeenableApiKeyEnv: 'Credential reference',
        hKeenableApiKeyEnv: 'For example KEENABLE_API_KEY. The key itself goes in the key boxes below.',
        fKeenableBaseURL: 'API base URL',
        hKeenableBaseURL: 'Empty uses the default endpoint.',
        fKeenableSearchEnabled: 'Keenable search',
        hKeenableSearchEnabled: 'Off removes it from search routing.',
        fKeenableFetchEnabled: 'Keenable fetch',
        hKeenableFetchEnabled: 'Off removes it from fetch routing.',
        fExaEnabled: 'Enable Exa',
        hExaEnabled: 'Neural search plus its own reader.',
        fExaApiKeyEnv: 'Credential reference',
        hExaApiKeyEnv: 'For example EXA_API_KEY. The key itself goes in the key boxes below.',
        fExaBaseURL: 'API base URL',
        hExaBaseURL: 'Empty uses the default endpoint.',
        fExaSearchEnabled: 'Exa search',
        hExaSearchEnabled: 'Off removes it from search routing.',
        fExaFetchEnabled: 'Exa fetch',
        hExaFetchEnabled: 'Off removes it from fetch routing.',
        fBingEnabled: 'Enable Bing',
        hBingEnabled:
          'The keyless search floor and needs no credentials. It scrapes the search result page; see Security boundaries for the terms risk.',
        fBingBaseURL: 'SERP base URL',
        hBingBaseURL: 'Empty uses the default endpoint.',
        fBingMarket: 'Market code',
        hBingMarket: 'Sent as mkt when set. Empty lets Bing localize on its own.',
        fGithubEnabled: 'Enable GitHub',
        hGithubEnabled: 'Code and issue search through the official API.',
        fGithubApiKeyEnv: 'Credential reference',
        hGithubApiKeyEnv: 'Optional: anonymous requests work too. The token itself goes in the key boxes below.',
        fGithubBaseURL: 'API base URL',
        hGithubBaseURL: 'Empty uses the default endpoint.',
        fGithubSearchEnabled: 'GitHub search',
        hGithubSearchEnabled: 'Off removes it from search routing.',
        fGithubFetchEnabled: 'GitHub fetch',
        hGithubFetchEnabled: 'Off removes it from fetch routing.',
        fTavilyEnabled: 'Enable Tavily',
        hTavilyEnabled: 'Paid backend used as the last search fallback; without a key it takes the official keyless route.',
        fTavilyApiKeyEnv: 'Credential reference',
        hTavilyApiKeyEnv: 'For example TAVILY_API_KEY. The key itself goes in the key boxes below.',
        fTavilyBaseURL: 'API base URL',
        hTavilyBaseURL: 'Empty uses the default endpoint.',
        fTavilySearchEnabled: 'Tavily search',
        hTavilySearchEnabled: 'Off removes it from search routing.',
        fTavilyFetchEnabled: 'Tavily fetch',
        hTavilyFetchEnabled: 'Off removes it from fetch routing.',
        fTavilyIncludeAnswer: 'Include the Tavily answer',
        hTavilyIncludeAnswer: 'Merge the Tavily answer into the web_search body.',
        fFirecrawlEnabled: 'Enable Firecrawl',
        hFirecrawlEnabled: 'Paid backend used as the last fetch fallback; without a key it takes the official keyless route.',
        fFirecrawlApiKeyEnv: 'Credential reference',
        hFirecrawlApiKeyEnv: 'For example FIRECRAWL_API_KEY. The key itself goes in the key boxes below.',
        fFirecrawlBaseURL: 'API base URL',
        hFirecrawlBaseURL: 'Empty uses the default endpoint.',
        fFirecrawlSearchEnabled: 'Firecrawl search',
        hFirecrawlSearchEnabled: 'Off removes it from search routing.',
        fFirecrawlFetchEnabled: 'Firecrawl fetch',
        hFirecrawlFetchEnabled: 'Off removes it from fetch routing.',
        fCrawl4aiEnabled: 'Enable Crawl4AI',
        hCrawl4aiEnabled: 'Second anti-bot fetch fallback, after Tavily. It answers only when a key is configured.',
        fCrawl4aiApiKeyEnv: 'Credential reference',
        hCrawl4aiApiKeyEnv: 'For example CRAWL4AI_API_KEY. The key itself goes in the key boxes below.',
        fCrawl4aiBaseURL: 'API base URL',
        hCrawl4aiBaseURL: 'Empty takes this backend out of fetch routing.',
        fCrawl4aiFetchEnabled: 'Crawl4AI fetch',
        hCrawl4aiFetchEnabled: 'Off removes it from fetch routing.',
        fCrawl4aiSearchEnabled: 'Crawl4AI search',
        hCrawl4aiSearchEnabled: 'Off removes it from search routing.',
        fZhihuEnabled: 'Enable Zhihu',
        hZhihuEnabled: 'Chinese community search through the developer API.',
        fZhihuApiKeyEnv: 'Credential reference',
        hZhihuApiKeyEnv: 'The Access Secret reference, for example ZHIHU_API_KEY. The secret itself goes in the key boxes below.',
        fZhihuBaseURL: 'API base URL',
        hZhihuBaseURL: 'Empty uses the default endpoint.',
        fZhihuSearchEnabled: 'Zhihu search',
        hZhihuSearchEnabled: 'Off removes it from search routing.',
        fZhihuSearchMode: 'Search scope',
        hZhihuSearchMode: 'Whole site searches all of Zhihu; site only searches inside the query\u2019s own site.',
        fZhihuIncludeMetadata: 'Include metadata',
        hZhihuIncludeMetadata: 'Add the author, upvote and comment counts to the summary.',
        fHttpEnabled: 'Enable direct HTTP fetch',
        hHttpEnabled: 'Fetches a URL without a third-party extractor. It needs no credentials.',
        fFetchViaHostProxy: 'Direct fetch via host proxy',
        hFetchViaHostProxy:
          'Off pins the validated address to the connection, which an installed proxy cannot take over. On hands the request to the host fetch so its proxy policy applies, and the host then owns DNS re-binding protection.',
        fAihotEnabled: 'Enable AIHOT',
        hAihotEnabled: 'An AI news source that needs no credentials.',
        fAihotBaseURL: 'API base URL',
        hAihotBaseURL: 'Empty uses the default endpoint.',
        fXToolsEnabled: 'Enable X search',
        hXToolsEnabled:
          'Read-only post search, off by default. It uses the cookie you export against the web endpoint, not an official API, so you carry the risk. When on, only site:x.com queries reach it.',
        fXToolsCookieRef: 'Cookie reference',
        hXToolsCookieRef: 'The browser cookie reference, for example X_COOKIE. The cookie itself goes in the key box below.',
        fBilibiliToolsEnabled: 'Enable Bilibili search',
        hBilibiliToolsEnabled:
          'Routes a site:bilibili.com query here while this is on. Off by default; it needs your own signed-in cookie.',
        fBilibiliToolsCookieRef: 'Cookie reference',
        hBilibiliToolsCookieRef: 'The browser cookie reference, for example BILIBILI_COOKIE. The cookie itself goes in the key box below.',
        fXhsToolsEnabled: 'Enable Xiaohongshu search',
        hXhsToolsEnabled: 'Routes a site:xiaohongshu.com query here while this is on. Off by default; it needs your own signed-in cookie.',
        fXhsToolsCookieRef: 'Cookie reference',
        hXhsToolsCookieRef: 'The browser cookie reference, for example XIAOHONGSHU_COOKIE. The cookie itself goes in the key box below.',
        fSiliconflowEnabled: 'Enable SiliconFlow embeddings',
        hSiliconflowEnabled: 'BGE embeddings for semantic dedup.',
        fSiliconflowApiKeyEnv: 'Credential reference',
        hSiliconflowApiKeyEnv: 'For example SILICONFLOW_API_KEY. The key itself goes in the key boxes below.',
        fSiliconflowBaseURL: 'API base URL',
        hSiliconflowBaseURL: 'Empty uses the default endpoint.',
        fSiliconflowEmbeddingsEnabled: 'Enable semantic dedup',
        hSiliconflowEmbeddingsEnabled:
          'Drop near-duplicate results using their embeddings. Needs a SiliconFlow key; without one it does not run.',
        fSiliconflowEmbeddingModel: 'Embedding model',
        hSiliconflowEmbeddingModel: 'The model id semantic dedup embeds with.',
        fSemanticDedupThreshold: 'Semantic dedup threshold',
        hSemanticDedupThreshold: 'Cosine similarity above which two results count as one (0-1). Higher keeps more.',
        fEnrichEnabled: 'Evidence enrichment',
        hEnrichEnabled: 'Fetch the first few results and regenerate their summaries.',
        fEnrichTopN: 'Enriched results',
        hEnrichTopN: 'How many of the first results get enriched (0-10).',
        fEnrichSummaryMinChars: 'Minimum summary length',
        hEnrichSummaryMinChars: 'The shortest summary enrichment may write.',
        fEnrichSummaryMaxChars: 'Maximum summary length',
        hEnrichSummaryMaxChars: 'The longest summary enrichment may write.',
        fRequestTimeoutMs: 'Request timeout (ms)',
        hRequestTimeoutMs: 'How long one backend call may take.',
        fMaxFetchChars: 'Fetch body limit',
        hMaxFetchChars: 'The most characters web_fetch returns.',
        fMaxSnippetChars: 'Snippet limit',
        hMaxSnippetChars: 'The most characters one search summary may carry.',
        fMinDirectHtmlChars: 'SPA shell threshold',
        hMinDirectHtmlChars: 'Direct HTML shorter than this counts as an app shell, not a page.',
        fSearchCacheTtlMs: 'Search cache TTL (ms)',
        hSearchCacheTtlMs: 'How long a search answer stays cached.',
        fSearchCacheMaxEntries: 'Search cache entries',
        hSearchCacheMaxEntries: 'How many search answers the cache keeps.',
        fFetchCacheTtlMs: 'Fetch cache TTL (ms)',
        hFetchCacheTtlMs: 'How long a fetched page stays cached.',
        fFetchCacheMaxEntries: 'Fetch cache entries',
        hFetchCacheMaxEntries: 'How many fetched pages the cache keeps.',
        fFallbackFailureClasses: 'Failure classes that fall back',
        hFallbackFailureClasses: 'Leave all unchecked to stop on any failure instead of trying the next backend.',
        fBreakerFailureThreshold: 'Breaker threshold',
        hBreakerFailureThreshold: 'Consecutive failures before a backend starts cooling down.',
        fBreakerCooldownMs: 'Breaker cooldown (ms)',
        hBreakerCooldownMs: 'How long a backend stays out after it trips.',
        credentialHint: 'The reference names an environment key or a stored credential. The key itself is written below, never shown back.',
        keySlot: 'Key {n}',
        keyHint: 'Written to the host credential store. A stored key never comes back, so this box starts empty.',
        cookieSlot: 'Cookie',
        configured: 'Configured',
        notConfigured: 'Not configured',
        addKey: 'Add key',
        removeKey: 'Remove',
        clearKeys: 'Mark for clearing',
        pendingClear: 'Pending removal',
        savedKey: 'Saved a key for {name}.',
        clearedKey: 'Cleared the keys for {name}.',
        oneKeyPerBox: 'One key per box. Use Add key for another one.',
        keySaveFailed: 'The key could not be saved. Try again.',
        keyChangedElsewhere: 'A key changed elsewhere. Refresh the page before saving.',
        keyConflictUnreadable: 'Could not confirm whether a key changed elsewhere. Refresh the page before saving.',
        verifySearch: 'Verify search',
        verifyFetch: 'Verify fetch',
        verifying: 'Verifying…',
        verifyOk: 'Ready in {ms} ms, {count} results.',
        verifyFetchOk: 'Fetch reached HTTP {status} in {ms} ms.',
        verifyOkSlot: 'Ready in {ms} ms, {count} results. Using key #{slot}.',
        verifyFetchOkSlot: 'Fetch reached HTTP {status} in {ms} ms. Using key #{slot}.',
        verifyFailed: 'Verify failed: {reason}',
        verifyFailedNoDetail: 'Verify failed. Check the network and try again.',
        verifyReasonAuth: 'PAT invalid or expired (HTTP {status}). Generate a new one and save it.',
        verifyReasonRateLimited: 'Rate limited (HTTP {status}). Try again later.',
        verifyReasonServer: 'Provider temporarily unavailable (HTTP {status}). Try again later.',
        quotaUnsupported: 'Usage is not available for this backend.',
        quotaLoading: 'Read usage',
        quotaLabel: 'Usage: {text}',
        quotaFailed: 'Usage could not be read: {reason}',
        quotaFailedNoDetail: 'Usage could not be read.',
        loadModels: 'Load models',
        modelsLoading: 'Loading models…',
        modelsLoaded: '{count} models loaded.',
        modelsFailed: 'Models could not be loaded: {reason}',
        modelsFailedNoDetail: 'Models could not be loaded.',
        pickModel: 'Pick a model',
        backendConfigured: 'Configured',
        backendPending: 'Key to fill',
        backendKeylessTrial: 'Keyless, may be limited',
        keyTierNone: 'No key needed',
        backendOff: 'Off',
        backendUnverified: 'Not verified',
        backendVerified: 'Search verified',
        backendFetchVerified: 'Fetch verified',
        enableBackend: 'Enable {name}',
        fcQuota: 'quota: 402/429 rate limit',
        fcAuth: 'auth: 401/403',
        fcBotWall: 'bot wall: target blocked us',
        fcTransient: 'transient: timeouts and 5xx',
        fcInvalidResponse: 'invalid response: broken or empty',
        fcUnknown: 'unknown: any other recoverable failure',
        numberInvalid: 'Enter a number.',
        numberIntegerInvalid: 'Enter a whole number.',
        numberRangeInvalid: 'Enter a number between {min} and {max}.',
        orderInvalid: '{ids} is not a backend id.',
        unsaved: 'Not saved',
        undo: 'Undo',
        advanced: 'Advanced settings',
        expandGroup: 'Show {name}',
        collapseGroup: 'Hide {name}',
        fieldHelp: 'About {name}',
        keySlotConfigured: '{label} is configured',
      };

      const zh = {
        loading: '正在读取设置…',
        unavailable: '宿主当前没有提供这个插件的设置域。',
        credentialsFailed: '凭据状态读取失败，密钥的配置标记可能不准。',
        readOnly: '当前部署以只读方式保存设置。',
        save: '保存',
        saving: '保存中…',
        saveFailed: '宿主拒绝了这次保存，没有写入任何配置；检查填写的值后重试。',
        saveConflict: '设置已在别处改动，这次保存没有写入；你的修改还留着，再保存一次即可写入当前配置。',
        saveKeysFailed: '配置已保存，但 Key 没有存进去，请重试。',
        saveUnreachable: '没能连通宿主，检查网络后重试。',
        cardSearch: '搜索',
        cardFetch: '抓取',
        cardBackends: '后端与凭据',
        cardRouting: '路由顺序与回退',
        statusMode: '{mode}模式',
        presetTitle: '搜索质量',
        presetEasy: '省心',
        presetBalanced: '均衡',
        presetFull: '全能',
        presetCustom: '自定义',
        presetFactory: '出厂默认',
        presetEasyNote: '只用免 Key 后端',
        presetBalancedNote: '免 Key 加匿名额度',
        presetFullNote: '全部后端，要几个 Key',
        presetKeysNone: '0 个 Key 待填',
        presetKeysOne: '1 个 Key 待填',
        presetKeysMany: '{count} 个 Key 待填',
        presetNow: '当前生效：{name} · {backends} 个后端 · {keys}',
        statusFlag: '{name}{state}',
        stateOn: '开',
        stateOff: '关',
        capabilityMissingKey: '缺 Key，当前未生效',
        capabilityBlockedSummary: '{count} 项缺 Key 未生效',
        summaryCapabilities: '{count} 项能力',
        summaryParameters: '{count} 项参数',
        statusRoutingRole: '顺序按语言自动',
        statusRoutingTable: '顺序按顺序表',
        statusRoutingCounts: '搜索 {search} 家 / 抓取 {fetch} 家',
        statusBackendsKeys: ' · {keys}',
        statusBackends: '{total} 个后端 · {enabled} 个已启用',
        groupQuality: '质量参数',
        groupEnrich: '证据增强参数',
        groupOrders: '顺序表',
        groupLimits: '限额与缓存',
        groupFallback: '回退与熔断',
        groupTransport: '传输',
        optFast: '快速',
        optQuality: '质量',
        optClean: '干净',
        optAuto: '自动',
        optCn: '中文区',
        optIntl: '国际区',
        optGlobal: '全网',
        optSite: '站内',
        backendAnysearch: 'AnySearch',
        backendAnysearchDesc: '免费搜索与抓取池。',
        backendKeenable: 'Keenable',
        backendKeenableDesc: '带月度额度的免费池。',
        backendExa: 'Exa',
        backendExaDesc: '神经搜索加自带 reader。',
        backendBing: 'Bing',
        backendBingDesc: '免 Key 的搜索保底。',
        backendGithub: 'GitHub',
        backendGithubDesc: '通过官方 API 搜索代码与 issue。',
        backendTavily: 'Tavily',
        backendTavilyDesc: '付费搜索兜底，官方文档与新闻补充也用它。不填 Key 走官方 keyless 通路，按 IP 限流。',
        backendFirecrawl: 'Firecrawl',
        backendFirecrawlDesc: '付费抓取兜底。不填 Key 走官方 keyless 通路，按 IP 限流。',
        backendCrawl4ai: 'Crawl4AI',
        backendCrawl4aiDesc: '付费搜索与抓取兜底，真 Chrome 加住宅代理。必须有 Key，没有 Key 时自动退出链路。',
        backendZhihu: '知乎',
        backendZhihuDesc: '中文社区搜索。',
        backendAihot: 'AIHOT',
        backendAihotDesc: 'AI 新闻源。',
        backendHttp: '直连 HTTP',
        backendHttpDesc: '不经抽取器直接抓页面。',
        backendX: 'X 搜索',
        backendXDesc: '只读推文搜索。',
        backendBilibili: 'B 站',
        backendBilibiliDesc: '只读视频搜索。',
        backendXhs: '小红书',
        backendXhsDesc: '只读笔记搜索。',
        backendSiliconflow: 'SiliconFlow',
        backendSiliconflowDesc: 'BGE 向量，不是搜索后端。',
        fSearchMode: '搜索模式',
        hSearchMode: '质量模式合并免费源后排序，并增强前五条证据；快速模式单后端按顺序。',
        fFetchMode: '抓取模式',
        hFetchMode: '快速优先直连 HTTP；干净优先正文抽取引擎。',
        fQualityMaxEngines: '并行引擎数',
        hQualityMaxEngines: '质量模式一次并行查询几个引擎（1-8）。',
        fQualityExcludedProviders: '质量模式排除的后端',
        hQualityExcludedProviders: '逗号分隔的后端 id，例如 tavily,firecrawl；留空不排除。',
        fFastPrimaryProvider: '快速模式首选后端',
        hFastPrimaryProvider: '后端 id，例如 keenable；留空按角色表顺序，关掉意图路由时按默认顺序。',
        fFastMaxFallbacks: '快速模式回退家数',
        hFastMaxFallbacks: '首选失败后再试几家（0-5）；默认 5 表示把快速前缀试完，没配 Key 被跳过的后端不占名额。',
        fCleanExtractProviders: '干净抓取抽取引擎',
        hCleanExtractProviders: '逗号分隔的后端 id，按优先顺序。',
        fIntentRouting: '意图路由',
        hIntentRouting: '命中技术、新闻或中文社区路由时改用角色表顺序。',
        fLanguageRouting: '语言路由',
        hLanguageRouting: '检测查询语言并传给 Tavily 与 AnySearch。',
        fOfficialDocsEnabled: '官方文档补充',
        hOfficialDocsEnabled: '结果未命中官方域时补一次受限搜索。',
        fNewsFreshnessEnabled: '新闻时效补充',
        hNewsFreshnessEnabled: '新闻查询的免费结果太旧时补一次新闻搜索。',
        fChineseSearchOrder: '含中文查询的搜索顺序',
        hChineseSearchOrder: '只在快速模式且关掉意图路由时用于含汉字的查询；开着时按角色表顺序。',
        fDefaultSearchOrder: '默认搜索顺序',
        hDefaultSearchOrder: '只在快速模式且关掉意图路由时用于其余查询；开着时按角色表顺序。',
        fFetchOrder: '快速抓取顺序',
        hFetchOrder: '逗号分隔的后端 id，按回退顺序。',
        fCleanFetchOrder: '干净抓取顺序',
        hCleanFetchOrder: '逗号分隔的后端 id，按回退顺序。',
        fAnysearchEnabled: '启用 AnySearch',
        hAnysearchEnabled: '免费额度池，搜索与抓取都能用。',
        fAnysearchApiKeyEnv: '凭据引用名',
        hAnysearchApiKeyEnv: '例如 ANYSEARCH_API_KEY。Key 本体写在下面的密钥框里。',
        fAnysearchBaseURL: 'API 地址',
        hAnysearchBaseURL: '留空用默认地址。',
        fAnysearchSearchEnabled: 'AnySearch 搜索',
        hAnysearchSearchEnabled: '关掉后不参与搜索路由。',
        fAnysearchFetchEnabled: 'AnySearch 抓取',
        hAnysearchFetchEnabled: '关掉后不参与抓取路由。',
        fAnysearchTag: '垂直领域 tag',
        hAnysearchTag: '留空走通用搜索。',
        fAnysearchZone: '搜索区域',
        hAnysearchZone: '自动由服务端判断；另外两个把区域钉死。',
        fAnysearchCleanContent: '正文清洗',
        hAnysearchCleanContent: '抓取时是否清洗返回的正文。',
        fKeenableEnabled: '启用 Keenable',
        hKeenableEnabled: '带月度额度的免费池。',
        fKeenableApiKeyEnv: '凭据引用名',
        hKeenableApiKeyEnv: '例如 KEENABLE_API_KEY。Key 本体写在下面的密钥框里。',
        fKeenableBaseURL: 'API 地址',
        hKeenableBaseURL: '留空用默认地址。',
        fKeenableSearchEnabled: 'Keenable 搜索',
        hKeenableSearchEnabled: '关掉后不参与搜索路由。',
        fKeenableFetchEnabled: 'Keenable 抓取',
        hKeenableFetchEnabled: '关掉后不参与抓取路由。',
        fExaEnabled: '启用 Exa',
        hExaEnabled: '神经搜索加自带 reader。',
        fExaApiKeyEnv: '凭据引用名',
        hExaApiKeyEnv: '例如 EXA_API_KEY。Key 本体写在下面的密钥框里。',
        fExaBaseURL: 'API 地址',
        hExaBaseURL: '留空用默认地址。',
        fExaSearchEnabled: 'Exa 搜索',
        hExaSearchEnabled: '关掉后不参与搜索路由。',
        fExaFetchEnabled: 'Exa 抓取',
        hExaFetchEnabled: '关掉后不参与抓取路由。',
        fBingEnabled: '启用 Bing',
        hBingEnabled: '免 Key 的搜索保底，不需要任何凭据。抓的是搜索结果页，条款风险见安全边界。',
        fBingBaseURL: 'SERP 地址',
        hBingBaseURL: '留空用默认地址。',
        fBingMarket: '市场代码',
        hBingMarket: '非空时作为 mkt 发送；留空由 Bing 自行本地化。',
        fGithubEnabled: '启用 GitHub',
        hGithubEnabled: '通过官方 API 搜索代码与 issue。',
        fGithubApiKeyEnv: '凭据引用名',
        hGithubApiKeyEnv: '可选，匿名请求也能用。Token 本体写在下面的密钥框里。',
        fGithubBaseURL: 'API 地址',
        hGithubBaseURL: '留空用默认地址。',
        fGithubSearchEnabled: 'GitHub 搜索',
        hGithubSearchEnabled: '关掉后不参与搜索路由。',
        fGithubFetchEnabled: 'GitHub 抓取',
        hGithubFetchEnabled: '关掉后不参与抓取路由。',
        fTavilyEnabled: '启用 Tavily',
        hTavilyEnabled: '付费后端，作为搜索的最后一层兜底；没 Key 时走官方 keyless 通路。',
        fTavilyApiKeyEnv: '凭据引用名',
        hTavilyApiKeyEnv: '例如 TAVILY_API_KEY。Key 本体写在下面的密钥框里。',
        fTavilyBaseURL: 'API 地址',
        hTavilyBaseURL: '留空用默认地址。',
        fTavilySearchEnabled: 'Tavily 搜索',
        hTavilySearchEnabled: '关掉后不参与搜索路由。',
        fTavilyFetchEnabled: 'Tavily 抓取',
        hTavilyFetchEnabled: '关掉后不参与抓取路由。',
        fTavilyIncludeAnswer: '并入 Tavily 答案',
        hTavilyIncludeAnswer: '把 Tavily 的答案并进 web_search 正文。',
        fFirecrawlEnabled: '启用 Firecrawl',
        hFirecrawlEnabled: '付费后端，作为抓取的最后一层兜底；没 Key 时走官方 keyless 通路。',
        fFirecrawlApiKeyEnv: '凭据引用名',
        hFirecrawlApiKeyEnv: '例如 FIRECRAWL_API_KEY。Key 本体写在下面的密钥框里。',
        fFirecrawlBaseURL: 'API 地址',
        hFirecrawlBaseURL: '留空用默认地址。',
        fFirecrawlSearchEnabled: 'Firecrawl 搜索',
        hFirecrawlSearchEnabled: '关掉后不参与搜索路由。',
        fFirecrawlFetchEnabled: 'Firecrawl 抓取',
        hFirecrawlFetchEnabled: '关掉后不参与抓取路由。',
        fCrawl4aiEnabled: '启用 Crawl4AI',
        hCrawl4aiEnabled: '第二层反爬抓取兜底，排在 Tavily 之后；没配 Key 时由它自动退出链路。',
        fCrawl4aiApiKeyEnv: '凭据引用名',
        hCrawl4aiApiKeyEnv: '例如 CRAWL4AI_API_KEY。Key 本体写在下面的密钥框里。',
        fCrawl4aiBaseURL: 'API 地址',
        hCrawl4aiBaseURL: '清空后这一家不参与抓取。',
        fCrawl4aiFetchEnabled: 'Crawl4AI 抓取',
        hCrawl4aiFetchEnabled: '关掉后不参与抓取路由。',
        fCrawl4aiSearchEnabled: 'Crawl4AI 搜索',
        hCrawl4aiSearchEnabled: '关掉后不参与搜索路由。',
        fZhihuEnabled: '启用知乎',
        hZhihuEnabled: '通过开发者 API 搜索中文社区内容。',
        fZhihuApiKeyEnv: '凭据引用名',
        hZhihuApiKeyEnv: '填 Access Secret 的引用名，例如 ZHIHU_API_KEY。Secret 本体写在下面的密钥框里。',
        fZhihuBaseURL: 'API 地址',
        hZhihuBaseURL: '留空用默认地址。',
        fZhihuSearchEnabled: '知乎搜索',
        hZhihuSearchEnabled: '关掉后不参与搜索路由。',
        fZhihuSearchMode: '搜索范围',
        hZhihuSearchMode: '全网搜整个知乎；站内只搜查询自带的站点。',
        fZhihuIncludeMetadata: '带元数据',
        hZhihuIncludeMetadata: '摘要里加作者、赞同与评论数。',
        fHttpEnabled: '启用直连 HTTP 抓取',
        hHttpEnabled: '不经第三方抽取器直接抓页面，不需要凭据。',
        fFetchViaHostProxy: '直连抓取走宿主代理',
        hFetchViaHostProxy:
          '关：把校验过的地址钉到连接上，装好的企业代理接管不了这条连接。开：请求交给宿主的 fetch，代理策略生效，DNS 重绑定的防护改由宿主负责。',
        fAihotEnabled: '启用 AIHOT',
        hAihotEnabled: 'AI 新闻源，不需要凭据。',
        fAihotBaseURL: 'API 地址',
        hAihotBaseURL: '留空用默认地址。',
        fXToolsEnabled: '启用 X 搜索',
        hXToolsEnabled:
          '只读推文搜索，默认关闭。用你导出的 Cookie 走网页端接口，不是官方 API，风险自负。打开后只对带 site:x.com 的查询生效。',
        fXToolsCookieRef: 'Cookie 引用名',
        hXToolsCookieRef: '填浏览器导出的 Cookie 引用名，例如 X_COOKIE。Cookie 本体写在下面的密钥框里。',
        fBilibiliToolsEnabled: '启用 B 站搜索',
        hBilibiliToolsEnabled: '开着时把带 site:bilibili.com 的查询交给它。默认关闭，需要你自己的登录 cookie。',
        fBilibiliToolsCookieRef: 'Cookie 引用名',
        hBilibiliToolsCookieRef: '填浏览器导出的 Cookie 引用名，例如 BILIBILI_COOKIE。Cookie 本体写在下面的密钥框里。',
        fXhsToolsEnabled: '启用小红书搜索',
        hXhsToolsEnabled: '开着时把带 site:xiaohongshu.com 的查询交给它。默认关闭，需要你自己的登录 cookie，风控最严。',
        fXhsToolsCookieRef: 'Cookie 引用名',
        hXhsToolsCookieRef: '填浏览器导出的 Cookie 引用名，例如 XIAOHONGSHU_COOKIE。Cookie 本体写在下面的密钥框里。',
        fSiliconflowEnabled: '启用 SiliconFlow 语义去重',
        hSiliconflowEnabled: '质量模式语义去重的 BGE 向量。',
        fSiliconflowApiKeyEnv: '凭据引用名',
        hSiliconflowApiKeyEnv: '例如 SILICONFLOW_API_KEY。Key 本体写在下面的密钥框里。',
        fSiliconflowBaseURL: 'API 地址',
        hSiliconflowBaseURL: '留空用默认地址。',
        fSiliconflowEmbeddingsEnabled: '启用语义去重',
        hSiliconflowEmbeddingsEnabled: '用向量把近乎重复的结果去掉。要 SiliconFlow Key，缺 Key 时开关开着也不跑。',
        fSiliconflowEmbeddingModel: 'Embedding 模型',
        hSiliconflowEmbeddingModel: '语义去重用的模型 id。',
        fSemanticDedupThreshold: '语义去重阈值',
        hSemanticDedupThreshold: '余弦相似度超过这条线算重复（0-1），越大留得越多。',
        fEnrichEnabled: '证据增强',
        hEnrichEnabled: '抓取前几条结果正文并重新生成摘要。',
        fEnrichTopN: '增强条数',
        hEnrichTopN: '参与增强的前几条结果（0-10）。',
        fEnrichSummaryMinChars: '摘要最小字符数',
        hEnrichSummaryMinChars: '增强摘要能写的最短长度。',
        fEnrichSummaryMaxChars: '摘要最大字符数',
        hEnrichSummaryMaxChars: '增强摘要能写的最长长度。',
        fRequestTimeoutMs: '请求超时（毫秒）',
        hRequestTimeoutMs: '单次后端调用最多等多久。',
        fMaxFetchChars: '抓取正文上限',
        hMaxFetchChars: 'web_fetch 最多返回多少字符。',
        fMaxSnippetChars: '摘要上限',
        hMaxSnippetChars: '每条搜索摘要最多多少字符。',
        fMinDirectHtmlChars: 'SPA 空壳阈值',
        hMinDirectHtmlChars: '直连 HTML 短于这个字符数就当作应用空壳，不是正文页。',
        fSearchCacheTtlMs: '搜索缓存 TTL（毫秒）',
        hSearchCacheTtlMs: '一条搜索答案缓存多久。',
        fSearchCacheMaxEntries: '搜索缓存条数',
        hSearchCacheMaxEntries: '缓存最多留几条搜索答案。',
        fFetchCacheTtlMs: '抓取缓存 TTL（毫秒）',
        hFetchCacheTtlMs: '抓下来的页面缓存多久。',
        fFetchCacheMaxEntries: '抓取缓存条数',
        hFetchCacheMaxEntries: '缓存最多留几个抓取的页面。',
        fFallbackFailureClasses: '允许回退的失败类别',
        hFallbackFailureClasses: '全不选表示任何失败都直接中止，不换下一家。',
        fBreakerFailureThreshold: '熔断阈值',
        hBreakerFailureThreshold: '连续失败多少次后开始冷却。',
        fBreakerCooldownMs: '冷却时长（毫秒）',
        hBreakerCooldownMs: '熔断后这个后端停多久。',
        credentialHint: '引用名指向环境变量或凭据库里的一条凭据。Key 本体在下面写入，不会回显。',
        keySlot: 'Key {n}',
        keyHint: '写入宿主的凭据库。已存的 Key 不会回显，所以这个框总是空的。',
        cookieSlot: 'Cookie',
        configured: '已配置',
        notConfigured: '未配置',
        addKey: '添加 Key',
        removeKey: '移除',
        clearKeys: '标记清除',
        pendingClear: '待清除',
        savedKey: '已保存 {name} 的 Key。',
        clearedKey: '已清除 {name} 的 Key。',
        oneKeyPerBox: '一个框只写一个 Key。多加一个 Key 用「添加 Key」。',
        keySaveFailed: 'Key 没有存进去，请重试。',
        keyChangedElsewhere: 'Key 在别处被改过，刷新页面后再保存。',
        keyConflictUnreadable: '没法确认 Key 有没有被别处改过，刷新页面后再保存。',
        verifySearch: '验证搜索',
        verifyFetch: '验证抓取',
        verifying: '验证中…',
        verifyOk: '{ms} 毫秒就绪，{count} 条结果。',
        verifyFetchOk: '抓取 {ms} 毫秒到达 HTTP {status}。',
        verifyOkSlot: '{ms} 毫秒就绪，{count} 条结果。用的是第 {slot} 把 Key。',
        verifyFetchOkSlot: '{ms} 毫秒到达 HTTP {status}。用的是第 {slot} 把 Key。',
        verifyFailed: '验证失败：{reason}',
        verifyFailedNoDetail: '验证失败，请检查网络后重试。',
        verifyReasonAuth: 'PAT 无效或已过期（HTTP {status}），请重新生成后保存',
        verifyReasonRateLimited: '触发限流（HTTP {status}），请稍后重试',
        verifyReasonServer: 'Provider 暂时不可用（HTTP {status}），请稍后重试',
        quotaUnsupported: '这个后端查不到剩余额度。',
        quotaLoading: '查额度',
        quotaLabel: '剩余额度：{text}',
        quotaFailed: '额度读取失败：{reason}',
        quotaFailedNoDetail: '额度读取失败。',
        loadModels: '拉取模型',
        modelsLoading: '正在拉取模型…',
        modelsLoaded: '拉到 {count} 个模型。',
        modelsFailed: '模型拉取失败：{reason}',
        modelsFailedNoDetail: '模型拉取失败。',
        pickModel: '选一个模型',
        backendConfigured: '已配置',
        backendPending: '待填 Key',
        backendKeylessTrial: '免 Key 可试',
        keyTierNone: '免 Key',
        backendOff: '已关闭',
        backendUnverified: '未验证',
        backendVerified: '搜索已验证',
        backendFetchVerified: '抓取已验证',
        enableBackend: '启用 {name}',
        fcQuota: 'quota：402/429 配额限流',
        fcAuth: 'auth：401/403 鉴权',
        fcBotWall: 'bot-wall：目标站点拦截',
        fcTransient: 'transient：超时与服务端错误',
        fcInvalidResponse: 'invalid-response：坏响应或空内容',
        fcUnknown: 'unknown：其余可恢复失败',
        numberInvalid: '填一个数字。',
        numberIntegerInvalid: '填整数。',
        numberRangeInvalid: '填 {min} 到 {max} 之间的数字。',
        orderInvalid: '{ids} 不是后端 id。',
        unsaved: '未保存',
        undo: '撤销',
        advanced: '高级设置',
        expandGroup: '展开 {name}',
        collapseGroup: '收起 {name}',
        fieldHelp: '关于 {name}',
        keySlotConfigured: '{label} 已配置',
      };

      function serverReason(data: { code?: unknown; message?: unknown } | null) {
        if (data === null || typeof data !== 'object') return '';
        const code = typeof data.code === 'string' ? data.code : '';
        const message = typeof data.message === 'string' ? data.message : '';
        if (code && message) return `${code}: ${message}`;
        return message || code;
      }

      async function safeCall(call: () => Promise<HostAnswer | undefined>): Promise<HostAnswer> {
        try {
          const result = await call();
          return result ?? { ok: false };
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
      }

      function isOk(result: HostAnswer | undefined) {
        return result?.ok === true;
      }

      const MODEL_KIND: Record<string, string | undefined> = { siliconflowEmbeddingModel: 'embedding' };

      const splitOrderIds = (text: string) => text.split(/[,;\s]+/u).filter((id) => id.length > 0);

      const formatField = (row: SettingsRow, value: unknown) => {
        if (row.control === 'switch') return value === true;
        if (row.control === 'checkgroup') return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
        if (row.control === 'menu') return typeof value === 'string' && value.length > 0 ? value : (row.options?.[0] ?? '');
        if (row.kind === 'number') return typeof value === 'number' ? String(value) : '';
        return typeof value === 'string' ? value : '';
      };

      const INTEGER_FIELDS = new Set(
        SETTINGS_SPEC.filter(
          (spec) => spec.kind === 'number' && (spec.coerce === 'positive-integer' || spec.coerce === 'non-negative-integer'),
        ).map((spec) => spec.key),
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
          if (INTEGER_FIELDS.has(row.key) && !Number.isSafeInteger(value)) return { kind: 'invalid', reason: 'integer' };
          if (row.min !== undefined && value < row.min) return { kind: 'invalid' };
          if (row.max !== undefined && value > row.max) return { kind: 'invalid' };
          return { kind: 'set', value };
        }
        if (row.kind === 'order') {
          const unknown = splitOrderIds(text).filter((id) => !PROVIDER_IDS.includes(id.toLowerCase()));
          if (unknown.length > 0) return { kind: 'invalid', unknown };
        }
        return text === '' ? { kind: 'unset' } : { kind: 'set', value: text };
      };

      function createDraft(scope: ConfigForm) {
        const staged = new Map<string, unknown>();
        const keyEdits = new Map<string, KeyEdit>();
        const listeners = new Set<() => void>();
        let baselineRevision: number | undefined;
        let credentialBaseline: Map<string, boolean> | undefined;
        let saving = false;
        let saveFailureKind: 'credentials' | 'refused' | 'conflict' | 'unreachable' | null = null;
        const announce = () => {
          for (const listener of listeners) listener();
        };
        return {
          subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
          snapshot() {
            return scope.getSnapshot();
          },
          field(key: string) {
            const row = ROWS_BY_KEY.get(key)!;
            const stored = formatField(row, scope.getSnapshot().value?.[key]);
            if (!staged.has(key)) return { value: stored, draft: false, invalid: false, unknown: [], stored };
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
              if (planField(ROWS_BY_KEY.get(key)!, value).kind === 'invalid') invalid = true;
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
            announce();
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
            announce();
          },
          keyClear(ref: string) {
            keyEdits.set(ref, { clear: true });
            saveFailureKind = null;
            announce();
          },
          keyDrop(ref: string) {
            if (!keyEdits.delete(ref)) return;
            announce();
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
          undo(key: string) {
            if (!staged.delete(key)) return;
            if (staged.size === 0) baselineRevision = undefined;
            announce();
          },
          discard() {
            if (staged.size === 0 && keyEdits.size === 0) return;
            staged.clear();
            keyEdits.clear();
            baselineRevision = undefined;
            announce();
          },
          async save() {
            const shell = this.shell();
            if (saving || !shell.available || !shell.writable || shell.invalid) return 'blocked';
            const operations: SettingsOperation[] = [];
            for (const [key, value] of staged) {
              const planned = planField(ROWS_BY_KEY.get(key)!, value);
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
                staged.clear();
                baselineRevision = undefined;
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

      const referenceOf = (backend: BackendRow, draft: Draft) =>
        backend.refKey === null ? '' : String(draft.field(backend.refKey).value ?? '').trim();

      const slotCount = (backend: BackendRow, reference: string, credentials: CredentialStatus, extra: Record<string, number>) => {
        if (reference === '') return 0;
        const configured = keyRefsFor(reference).filter((candidate) => credentials[candidate]?.configured === true).length;
        return Math.min(MAX_KEY_REFS, Math.max(1, configured) + (extra[backend.id] ?? 0));
      };

      const userSetSwitch = (draft: Draft, key: string) => {
        const snapshot = draft.snapshot();
        const named = (layer: unknown) => layer !== null && typeof layer === 'object' && Object.prototype.hasOwnProperty.call(layer, key);
        if (named(snapshot.user)) return true;
        return named(snapshot.base) && snapshot.value?.[key] !== snapshot.base[key];
      };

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
              const reason = detail.key === undefined ? detail.text : t(detail.key, detail.params);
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
                helpButton(ROWS_BY_KEY.get(backend.toggleKey)!),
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
            (row) =>
              row.card === card.id && row.fold === undefined && row.control === 'switch' && row.level === 'common' && row.group === null,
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
            return [
              ...foldCross(card).map((row) => flag(row.key)),
              blocked === 0 ? null : t('capabilityBlockedSummary', { count: blocked }),
            ]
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

      return {
        inject: ['slots', 'locale', 'remote', 'remote.credentials', 'configForms'],
        apply(ctx: PluginCtx) {
          ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-reach: settings locale');
          const t = ctx.locale.bind(NS);
          const Page = (props: Record<string, unknown>) => h(SettingsPage, { ...props, t, ctx });
          ctx.effect(
            () =>
              ctx.slots.inject('plugins.bundle.config', () =>
                ctx.slots.register(
                  {
                    name: 'plugins.bundle.config',
                    key: PACKAGE,
                    locale: NS,
                  },
                  Page,
                ),
              ),
            'dsh-reach: bundle settings page',
          );
          ctx.effect(() => {
            const root: Document | undefined = globalThis.document;
            if (root === undefined) return () => {};
            const el = root.createElement('style');
            el.textContent = SETTINGS_STYLE;
            root.head.appendChild(el);
            return () => el.remove();
          }, 'dsh-reach: settings style');
        },
      };
    },
  });
})();
