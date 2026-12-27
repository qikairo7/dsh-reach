import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

interface InstalledEntry {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly disabled?: unknown;
  readonly insert?: unknown;
  readonly config?: unknown;
}

const PLUGIN_ID = 'web-search-router';
const PLUGIN_NAME = '@qikairo7/dsh-reach';

function isPlugin(entry: InstalledEntry | null): entry is InstalledEntry & { id: string; name: string; config: object } {
  return (
    entry !== null &&
    typeof entry === 'object' &&
    entry.id === PLUGIN_ID &&
    entry.name === PLUGIN_NAME &&
    entry.disabled !== true &&
    entry.config !== null &&
    typeof entry.config === 'object'
  );
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('安装配置缺少对象值');
  return value as Record<string, unknown>;
}

export function readInstalledConfig(
  source = readFileSync(new URL('../../config/cordis.patch.yml', import.meta.url), 'utf8'),
): Record<string, unknown> {
  const document = parseDocument(source);
  if (document.errors.length > 0) throw document.errors[0];
  const entries = document.toJS() as unknown;
  if (!Array.isArray(entries)) throw new TypeError('安装配置必须是 Cordis 补丁条目数组');
  for (const entry of entries as InstalledEntry[]) {
    if (entry !== null && typeof entry === 'object' && isPlugin(entry)) return record(entry.config);
    if (entry === null || typeof entry !== 'object' || !Array.isArray(entry.insert)) continue;
    for (const inserted of entry.insert) {
      if (isPlugin(inserted)) return record(inserted.config);
    }
  }
  throw new TypeError('安装配置缺少 web-search-router config');
}
