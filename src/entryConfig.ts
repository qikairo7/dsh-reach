import z from '@deepseek-ai/schemastery';
import { assertNever, CREDENTIAL_REFERENCE_PATTERN, parseProviderOrder, SETTINGS_SPEC, settingDefault } from './settings.ts';
import type { SettingsSpec } from './settings.ts';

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
    case 'order': {
      const fallback = settingDefault(spec);
      return z
        .transform(z.string(), (value) => {
          const parsed = parseProviderOrder(value);
          if (parsed === undefined) {
            if (value.trim() === '') return '';
            throw new z.ValidationError(`invalid provider order: ${spec.key}`, { path: [] });
          }
          return parsed.join(',');
        })
        .default(fallback.join(','));
    }
    case 'failure-classes':
      return z.array(z.union(spec.values)).default([...settingDefault(spec)]);
    case 'string': {
      const schema =
        spec.role === undefined
          ? z.string()
          : z.transform(z.string().role(spec.role), (value) => {
              const trimmed = value.trim();
              if (!CREDENTIAL_REFERENCE_PATTERN.test(trimmed))
                throw new z.ValidationError(`invalid credential reference: ${spec.key}`, { path: [] });
              return trimmed;
            });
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
