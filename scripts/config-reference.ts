import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { format } from 'prettier';
import { CARDS, SETTINGS_UI } from '../src/client/catalog.ts';
import { en, fieldLabelKey, zh } from '../src/client/locale.ts';
import { settingDefault, SETTINGS_SPEC, type SettingsSpec } from '../src/settings.ts';

function code(value: string | number | boolean): string {
  return '`' + (value === '' ? '""' : String(value).replaceAll('|', '\\|')) + '`';
}

function options(spec: SettingsSpec, chinese: boolean): string {
  switch (spec.kind) {
    case 'enum':
    case 'failure-classes':
      return spec.values.map(code).join(', ');
    case 'boolean':
      return '`true`, `false`';
    case 'number': {
      const integer = spec.coerce === 'positive-integer' || spec.coerce === 'non-negative-integer';
      const kind = integer ? (chinese ? '整数' : 'Integer') : chinese ? '数值' : 'Number';
      if (spec.min === undefined) return spec.max === undefined ? kind : `${kind} ≤ ${spec.max}`;
      return spec.max === undefined ? `${kind} ≥ ${spec.min}` : `${kind} ${spec.min}–${spec.max}`;
    }
    case 'order':
      return chinese ? '来源 ID 列表' : 'Provider IDs';
    case 'string':
      if (spec.role === 'credential-ref') return chinese ? '凭据引用名' : 'Credential reference';
      return chinese ? '文本' : 'Text';
  }
}

const groups = Object.groupBy(SETTINGS_SPEC, ({ path }) => (path.includes('.') ? path.split('.')[0] : 'general'));
const cardTitles = new Map(CARDS.map(({ id, titleKey }) => [id, titleKey]));
const settingCards = new Map(SETTINGS_UI.map(({ key, card }) => [key, card]));

async function render(chinese: boolean): Promise<string> {
  const labels: Readonly<Record<string, string>> = chinese ? zh : en;
  const lines = chinese
    ? [
        '# 配置字段',
        '[English](./configuration.en.md) · [配置指南](https://github.com/qikairo7/dsh-reach/wiki/Configuration) · [返回首页](../README.md)',
        '按设置页名称、配置键或取值范围查配置时阅读本文。在 DSH profile 中使用表中的扁平键名。`""` 表示空字符串，`[]` 表示空列表。',
        '凭据字段只填引用名。请在设置页保存密钥。',
      ]
    : [
        '# Configuration fields',
        '[简体中文](./configuration.md) · [Configuration guide (Chinese)](https://github.com/qikairo7/dsh-reach/wiki/Configuration) · [Back to README](../README.en.md)',
        'Read this page to look up a setting by label, key, or allowed values. Use the flat keys below in your DSH profile. `""` means an empty string and `[]` means an empty list.',
        'Enter only a reference name in credential fields. Save the secret on the settings page.',
      ];
  const general: string[] = [];
  const providers: string[] = [];
  const sections: string[] = [];
  const addTable = (title: string, specs: readonly SettingsSpec[], navigation: string[]) => {
    navigation.push(`[${title}](#${title.toLowerCase().replaceAll(' ', '-')})`);
    const rows = [
      chinese ? '| 设置 | 配置键 | 默认值 | 取值 |' : '| Setting | Profile key | Default | Values |',
      '| --- | --- | --- | --- |',
    ];
    for (const spec of specs) {
      const value = settingDefault(spec);
      const initial = typeof value === 'object' ? value.map(code).join(', ') || '`[]`' : code(value);
      const label = labels[fieldLabelKey(spec.key)] ?? (chinese ? '无界面标签' : 'No UI label');
      rows.push(`| ${label} | ${code(spec.key)} | ${initial} | ${options(spec, chinese)} |`);
    }
    sections.push(`### ${title}`);
    if (specs.some(({ key }) => key === 'fastMaxFallbacks')) sections.push(`\`fastMaxFallbacks\` — ${labels.hFastMaxFallbacks}`);
    sections.push(rows.join('\n'));
  };
  sections.push(chinese ? '## 通用设置' : '## General');
  const cards = Object.groupBy(groups.general ?? [], ({ key }) => settingCards.get(key) ?? 'profile');
  for (const [card, specs] of Object.entries(cards)) {
    if (!specs) continue;
    const titleKey = cardTitles.get(card);
    addTable(titleKey ? labels[titleKey] : chinese ? '仅限配置文件' : 'Profile only', specs, general);
  }
  sections.push(chinese ? '## 按服务查找' : '## By service');
  for (const [name, specs] of Object.entries(groups)) {
    if (!specs || name === 'general') continue;
    addTable(labels['backend' + name[0].toUpperCase() + name.slice(1)] ?? name, specs, providers);
  }
  const source = chinese
    ? '本页根据[设置定义](../src/settings.ts)、[设置分组](../src/client/catalog.ts)和[界面文案](../src/client/locale.ts)生成。'
    : 'Generated from the [settings definitions](../src/settings.ts), [groups](../src/client/catalog.ts), and [UI labels](../src/client/locale.ts).';
  return format([...lines, general.join(' · '), providers.join(' · '), ...sections, source].join('\n\n'), {
    parser: 'markdown',
    proseWrap: 'preserve',
  });
}

const mode = process.argv[2];
if (mode !== '--write' && mode !== '--check') throw new Error('Expected --write or --check');
if (mode === '--write') mkdirSync('docs', { recursive: true });
for (const chinese of [true, false]) {
  const file = chinese ? 'docs/configuration.md' : 'docs/configuration.en.md';
  const expected = await render(chinese);
  if (mode === '--write') writeFileSync(file, expected);
  else if (!existsSync(file) || readFileSync(file, 'utf8') !== expected) {
    console.error(`${file} 缺失或与源码不符，请运行 pnpm docs:generate`);
    process.exitCode = 1;
  }
}
