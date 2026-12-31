import { canStartVerification } from '../verification-policy.ts';

let types = 0;
let lint = 0;
let docs = 0;
let compile = 0;
let packageCheck = 0;
let active = 0;
let stopped = false;
let dependencyOrder = true;
let noStartAfterStop = true;

export function startTypes() {
  const ready = types === 0;
  if (types === 0 && canStartVerification(ready, stopped, active, 2)) {
    noStartAfterStop = noStartAfterStop && !stopped;
    types = 1;
    active += 1;
  }
}

export function startLint() {
  const ready = lint === 0;
  if (lint === 0 && canStartVerification(ready, stopped, active, 2)) {
    noStartAfterStop = noStartAfterStop && !stopped;
    lint = 1;
    active += 1;
  }
}

export function startDocs() {
  const ready = docs === 0;
  if (docs === 0 && canStartVerification(ready, stopped, active, 2)) {
    noStartAfterStop = noStartAfterStop && !stopped;
    docs = 1;
    active += 1;
  }
}

export function startCompile() {
  const ready = types === 2;
  if (compile === 0 && canStartVerification(ready, stopped, active, 2)) {
    dependencyOrder = dependencyOrder && types === 2;
    noStartAfterStop = noStartAfterStop && !stopped;
    compile = 1;
    active += 1;
  }
}

export function startPackage() {
  const ready = compile === 2;
  if (packageCheck === 0 && canStartVerification(ready, stopped, active, 2)) {
    dependencyOrder = dependencyOrder && compile === 2;
    noStartAfterStop = noStartAfterStop && !stopped;
    packageCheck = 1;
    active += 1;
  }
}

export function finishTypes() {
  if (types === 1) {
    types = 2;
    active -= 1;
  }
}

export function finishLint() {
  if (lint === 1) {
    lint = 2;
    active -= 1;
  }
}

export function finishDocs() {
  if (docs === 1) {
    docs = 2;
    active -= 1;
  }
}

export function finishCompile() {
  if (compile === 1) {
    compile = 2;
    active -= 1;
  }
}

export function finishPackage() {
  if (packageCheck === 1) {
    packageCheck = 2;
    active -= 1;
  }
}

export function failTypes() {
  if (types === 1) {
    types = 3;
    stopped = true;
    active -= 1;
  }
}

export function interrupt() {
  stopped = true;
}

export const dependencyBeforeUse = () => dependencyOrder;
export const boundedConcurrency = () => active >= 0 && active <= 2;
export const failureStopsNewWork = () => noStartAfterStop;
