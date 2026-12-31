import z from '@deepseek-ai/schemastery';
import { PROVIDER_IDS } from './catalog.ts';
import { assertNever, CREDENTIAL_REFERENCE_PATTERN, SETTINGS_SPEC, settingDefault } from './settings.ts';
import type { SettingsSpec } from './settings.ts';

const PROVIDER_ID_PATTERN = `(?:${PROVIDER_IDS.map((id) => id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|')})`;
const PROVIDER_ORDER_PATTERN = new RegExp(`^[\\s,;]*(?:${PROVIDER_ID_PATTERN}(?:[\\s,;]+${PROVIDER_ID_PATTERN})*)?[\\s,;]*$`, 'i');

export type ConfigField = ReturnType<typeof configField>;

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
      return z.string().pattern(PROVIDER_ORDER_PATTERN).default(settingDefault(spec).join(','));
    case 'failure-classes':
      return z.array(z.union(spec.values)).default([...settingDefault(spec)]);
    case 'string': {
      const schema = spec.role === undefined ? z.string() : z.string().role(spec.role).pattern(CREDENTIAL_REFERENCE_PATTERN);
      return (spec.role === undefined ? schema : z.transform(schema, (value) => value.trim())).default(settingDefault(spec));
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
