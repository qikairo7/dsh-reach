import z from '@deepseek-ai/schemastery';
import { ValidationError } from '@deepseek-ai/cordis';
import { assertNever, parseProviderOrder, readConfigValue, SETTINGS_SPEC, settingDefault } from './settings.ts';
import type { SettingsSpec } from './settings.ts';

export type ConfigField = ReturnType<typeof configField>;

const CREDENTIAL_REFERENCE_INPUT_PATTERN = /^[ \t\r\n]*(?:[A-Za-z_][A-Za-z0-9_]*)?[ \t\r\n]*$/u;

export function validateOrderConfig(config: Readonly<Record<string, unknown>> | undefined): void {
  if (config === undefined) return;
  for (const spec of SETTINGS_SPEC) {
    if (spec.kind !== 'order') continue;
    const value = readConfigValue(config[spec.key]);
    if (value === undefined) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    if (parseProviderOrder(value) === undefined) {
      throw new ValidationError([{ message: `invalid provider order: ${spec.key}`, path: [spec.key] }]);
    }
  }
}

export function maybeVolatile(field: ConfigField) {
  return typeof field.volatile === 'function' ? field.volatile() : field;
}

export function configField(spec: SettingsSpec) {
  const kind = spec.kind;
  switch (spec.kind) {
    case 'enum':
      return z.union(spec.values).default(settingDefault(spec));
    case 'boolean':
      return z.boolean().default(settingDefault(spec));
    case 'order':
      return z.string().default(settingDefault(spec).join(','));
    case 'failure-classes':
      return z.array(z.union(spec.values)).default([...settingDefault(spec)]);
    case 'string': {
      const schema = spec.role === undefined ? z.string() : z.string().role(spec.role).pattern(CREDENTIAL_REFERENCE_INPUT_PATTERN);
      return schema.default(settingDefault(spec));
    }
    case 'number': {
      let schema = z.number();
      if (spec.step !== undefined) schema = schema.step(spec.step);
      if (spec.min !== undefined) schema = schema.min(spec.min);
      if (spec.max !== undefined) schema = schema.max(spec.max);
      return schema.default(settingDefault(spec));
    }
    default:
      return assertNever(spec, `unknown setting kind: ${kind}`);
  }
}

export const Config = z.object(Object.fromEntries(SETTINGS_SPEC.map((spec) => [spec.key, maybeVolatile(configField(spec))])));
