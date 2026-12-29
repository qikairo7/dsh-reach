function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TypeError(`${path} must be an object`);
  }
  return value;
}
export function arrayField(value: Record<string, unknown>, key: string, path: string): unknown[] {
  const field = value[key];
  if (!Array.isArray(field)) throw new TypeError(`${path} must be an array`);
  return field;
}
export function stringField(value: Record<string, unknown>, key: string, path: string): string {
  const field = value[key];
  if (typeof field !== 'string') throw new TypeError(`${path} must be a string`);
  return field;
}
export function optionalStringRecordField(value: Record<string, unknown>, key: string, path: string): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== 'string') throw new TypeError(`${path} must be a string`);
  return field;
}
export function parseRecord(text: string | undefined): Record<string, unknown> | undefined {
  if (typeof text !== 'string' || text.length === 0) return undefined;
  try {
    const value = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
export function optionalStringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === 'string' ? field : undefined;
}
export function numberField(value: Record<string, unknown>, key: string, path: string): number {
  const field = value[key];
  if (typeof field !== 'number' || !Number.isFinite(field)) throw new TypeError(`${path} must be a number`);
  return field;
}
export function messageField(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const message = value.message;
  return typeof message === 'string' && message.trim().length > 0 ? message.trim() : undefined;
}
