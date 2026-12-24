import { expect } from 'e2e';

export function expectThrows(fn: () => unknown, match?: string | RegExp): void {
  let thrown: unknown;
  let didThrow = false;
  try {
    fn();
  } catch (error) {
    didThrow = true;
    thrown = error;
  }
  expect(didThrow).toBe(true);
  if (match !== undefined && thrown !== undefined) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    if (typeof match === 'string') expect(message).toContain(match);
    else expect(message).toMatch(match);
  }
}

export async function expectRejects(fn: () => Promise<unknown>, match?: string | RegExp): Promise<void> {
  let thrown: unknown;
  let didThrow = false;
  try {
    await fn();
  } catch (error) {
    didThrow = true;
    thrown = error;
  }
  expect(didThrow).toBe(true);
  if (match !== undefined && thrown !== undefined) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    if (typeof match === 'string') expect(message).toContain(match);
    else expect(message).toMatch(match);
  }
}
