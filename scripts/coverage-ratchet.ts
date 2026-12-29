import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function loadThresholds(file: string): Promise<Map<string, number>> {
  const { COVERAGE_THRESHOLDS: config } = (await import(pathToFileURL(resolve(file)).href)) as { COVERAGE_THRESHOLDS?: unknown };
  if (!isRecord(config) || !isRecord(config.critical)) throw new Error(`${file} 缺少覆盖率配置`);
  const values = new Map<string, number>();
  function collect(label: string, entry: unknown, metrics: string[]) {
    if (!isRecord(entry)) throw new Error(`${label} 门槛缺失或无效`);
    for (const key of new Set([...metrics, ...Object.keys(entry)])) {
      const value = entry[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
        throw new Error(`${label}.${key} 必须是 0 到 100 的百分比`);
      }
      values.set(`${label}.${key}`, value);
    }
  }
  if (config.entry !== undefined) collect('entry', config.entry, ['lines', 'branches', 'functions']);
  if (config.client !== undefined) collect('client', config.client, ['lines', 'branches', 'functions']);
  collect('global', config.global, ['lines', 'branches', 'functions']);
  for (const [name, entry] of Object.entries(config.critical)) collect(`critical.${name}`, entry, ['lines', 'branches']);
  return values;
}

export async function compareThresholds(baseFile: string, currentFile = 'config/coverage.ts'): Promise<void> {
  if (!baseFile) throw new Error('缺少基线配置文件');
  const base = await loadThresholds(baseFile);
  const current = await loadThresholds(currentFile);
  for (const [key, minimum] of base) {
    const value = current.get(key);
    if (value === undefined) throw new Error(`缺少原有门槛 ${key}`);
    if (value < minimum) throw new Error(`${key} 从 ${minimum} 下调到 ${value}`);
  }
}
