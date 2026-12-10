#!/usr/bin/env node

import { spawnSync } from 'node:child_process';

export class FlowError extends Error {
  constructor(message, completedSteps = [], problems = []) {
    super(message);
    this.name = 'FlowError';
    this.completedSteps = completedSteps;
    this.problems = problems;
  }
}

export function execRunner(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', cwd: options.cwd });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? result.error?.message ?? '' };
}
