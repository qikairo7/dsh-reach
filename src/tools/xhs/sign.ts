import { loadPlatformModule } from './vm.ts';

export interface SignResult {
  x3: string;
  xs: string;
  xt: string;
  xs_common?: string;
}

export function signFull(input: Record<string, unknown>): SignResult {
  const module = loadPlatformModule('sign.js');
  return (module.signFull as (value: Record<string, unknown>) => SignResult)(input);
}

export function generateB1(options: Record<string, unknown>): string {
  const module = loadPlatformModule('b1.js');
  const result = (module.generateB1 as (value: Record<string, unknown>) => { b1: string })(options);
  return String(result.b1);
}
