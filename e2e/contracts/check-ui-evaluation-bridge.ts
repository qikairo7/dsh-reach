#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

import {
  anchorOf,
  findNode,
  loadClientDefinition,
  openSettingsPage,
  refusalOf,
  revealSetting,
  saveOf,
  settingsSection,
  stageEdit,
  textOf,
} from '../../scripts/helpers/client-fixture.ts';
import type { ClientFixtureOptions, FixtureElement, FixtureNode, SettingsSection } from '../../scripts/helpers/client-fixture.ts';
import { createInvariantRegistry, OFFLINE_FETCH_STUB, ok, runChecks } from '../../scripts/gates-lib.ts';
import type { SettingsOperation } from '../../src/client/host.ts';
import { createSettingsContext, installTsxEvaluationBridge, TSX_EVALUATION_BRIDGE_SOURCE } from '../ui-settings-behavior.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const loadedDefinition = loadClientDefinition();
ok(loadedDefinition !== undefined, 'client definition must load');
const definition = loadedDefinition;

const tsxArrowCallback = (value: number): number => {
  const describe = (item: number): number => item + 1;
  return describe(value);
};

const tsxDeclarationCallback = (value: number): number => {
  function step(item: number): number {
    return item + 1;
  }
  return step(value);
};

const legacyInlineBridge = (): void => {
  Object.defineProperty(globalThis, '__name', {
    value: (target: unknown) => target,
    configurable: true,
    writable: true,
  });
};

const tsxFramesShape = (total: number): Promise<number> =>
  new Promise<number>((resolve) => {
    let remaining = total;
    function step(): void {
      remaining -= 1;
      if (remaining <= 0) resolve(remaining);
      else step();
    }
    step();
  });

interface RecordedInitScript {
  readonly content: string;
}

interface RecordedContext {
  addInitScript(script: { content: string }): Promise<unknown>;
  readonly scripts: RecordedInitScript[];
}

function recordedContext(): RecordedContext {
  const scripts: RecordedInitScript[] = [];
  return {
    scripts,
    async addInitScript(script: { content: string }): Promise<unknown> {
      ok(typeof script === 'object' && script !== null, 'init script must be a content payload');
      ok(typeof script.content === 'string', 'init script content must be raw source text');
      scripts.push(script);
      return undefined;
    },
  };
}

function clickNode(node: FixtureNode | undefined, message: string): void {
  const onClick = node?.props.onClick;
  ok(typeof onClick === 'function', message);
  onClick();
}

function clickTab(tree: FixtureElement, endsWith: string): void {
  const tab = findNode(tree, (entry) => entry.props?.role === 'tab' && String(entry.props?.['aria-controls'] ?? '').endsWith(endsWith));
  ok(tab !== undefined, `tab ${endsWith} must render`);
  clickNode(tab, `tab ${endsWith} must handle clicks`);
}

function changeField(tree: FixtureElement, key: string, value: string): void {
  const anchor = anchorOf(tree, key);
  const input = findNode(anchor, (entry) => entry.type === 'input');
  const onChange = input?.props.onChange;
  ok(typeof onChange === 'function', `${key} input must accept edits`);
  onChange({ target: { value } });
}

function fieldValue(tree: FixtureElement, key: string): unknown {
  const anchor = anchorOf(tree, key);
  const input = findNode(anchor, (entry) => entry.type === 'input');
  return input?.props.value;
}

function undoField(tree: FixtureElement, key: string): void {
  const anchor = anchorOf(tree, key);
  const overridden = findNode(anchor, (entry) => entry.props?.['data-overridden'] === true);
  ok(overridden !== undefined, `${key} draft must render an undo control`);
  const reset = findNode(overridden, (entry) => entry.type === 'button');
  clickNode(reset, `${key} undo must be clickable`);
}

function saveDisabled(tree: FixtureElement): boolean | undefined {
  const save = saveOf(tree);
  ok(save !== undefined, 'save button must render');
  return save.props.disabled;
}

function saveLabel(tree: FixtureElement): string {
  const save = saveOf(tree);
  ok(save !== undefined, 'save button must render');
  return textOf(save);
}

function revisionHost(section: SettingsSection) {
  return (_operations: SettingsOperation[], expectedRevision?: number): boolean =>
    expectedRevision === undefined || expectedRevision === section.revision;
}

function sourceTree(dir: string): Array<{ file: string; text: string }> {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => {
      const full = join(entry.parentPath, entry.name);
      return { file: full, text: readFileSync(full, 'utf8') };
    });
}

interface EntryPayload {
  readonly arrow: string;
  readonly declaration: string;
  readonly frames: string;
  readonly arrowResult: number;
  readonly declarationResult: number;
}

function entryPayload(raw: unknown): EntryPayload {
  ok(raw !== null && typeof raw === 'object', 'entry payload must be an object');
  ok('arrow' in raw && typeof raw.arrow === 'string', 'entry payload must carry the arrow source');
  ok('declaration' in raw && typeof raw.declaration === 'string', 'entry payload must carry the declaration source');
  ok('frames' in raw && typeof raw.frames === 'string', 'entry payload must carry the frames source');
  ok('arrowResult' in raw && typeof raw.arrowResult === 'number', 'entry payload must carry the arrow result');
  ok('declarationResult' in raw && typeof raw.declarationResult === 'number', 'entry payload must carry the declaration result');
  return {
    arrow: raw.arrow,
    declaration: raw.declaration,
    frames: raw.frames,
    arrowResult: raw.arrowResult,
    declarationResult: raw.declarationResult,
  };
}

const ENTRY_FIXTURE = `const arrowCallback = (value: number): number => {
  const describe = (item: number): number => item + 1;
  return describe(value);
};
const declarationCallback = (value: number): number => {
  function step(item: number): number {
    return item + 1;
  }
  return step(value);
};
const framesShape = (total: number): Promise<number> =>
  new Promise<number>((resolve) => {
    let remaining = total;
    function step(): void {
      remaining -= 1;
      if (remaining <= 0) resolve(remaining);
      else step();
    }
    step();
  });
export const payload = JSON.stringify({
  arrow: String(arrowCallback),
  declaration: String(declarationCallback),
  frames: String(framesShape),
  arrowResult: arrowCallback(41),
  declarationResult: declarationCallback(41),
});
`;

function runEntry(mode: 'tsx' | 'compiled', entry: string): EntryPayload {
  const script = `const loaded = await import(${JSON.stringify(pathToFileURL(entry).href)}); process.stdout.write(loaded.payload);`;
  const args =
    mode === 'tsx' ? ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', script] : ['--input-type=module', '-e', script];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
  ok(result.status === 0, `${mode} entry failed: ${result.stderr}`);
  return entryPayload(JSON.parse(result.stdout));
}

const registry = createInvariantRegistry();
const TSX_RUNTIME = import.meta.url.endsWith('.ts');
const NAMED_PAYLOAD = '((value) => { const describe = __name((item) => item + 1, "describe"); return describe(value); })';

registry.invariant('ui-evaluation-bridge-red-green', async () => {
  if (TSX_RUNTIME) {
    ok(String(tsxArrowCallback).includes('__name('), 'tsx keepNames must wrap nested named arrows');
    ok(String(tsxDeclarationCallback).includes('__name(step'), 'tsx keepNames must also wrap nested function declarations');
    ok(String(tsxFramesShape).includes('__name(step'), 'tsx keepNames must wrap the frames-style function declaration');
    ok(String(legacyInlineBridge).includes('__name('), 'tsx keepNames must wrap an inline arrow init script bridge');
  } else {
    ok(!String(tsxArrowCallback).includes('__name('), 'compiled callbacks must not carry a tsx arrow wrapper');
    ok(!String(tsxDeclarationCallback).includes('__name('), 'compiled callbacks must not carry a tsx declaration wrapper');
    ok(!String(tsxFramesShape).includes('__name('), 'compiled frames callbacks must not carry a tsx wrapper');
    ok(!String(legacyInlineBridge).includes('__name('), 'compiled inline callbacks must not carry a tsx wrapper');
  }
  ok(!TSX_EVALUATION_BRIDGE_SOURCE.includes('__name('), 'bridge payload must not contain a __name call');
  const bare: Record<string, unknown> = {};
  vm.createContext(bare);
  assert.throws(
    () => vm.runInContext(`(${NAMED_PAYLOAD})(41)`, bare),
    /__name is not defined/u,
    'a callback carrying a __name call must fail without the bridge',
  );
  if (TSX_RUNTIME) {
    assert.throws(
      () => vm.runInContext(`(${String(tsxArrowCallback)})(41)`, bare),
      /__name is not defined/u,
      'a tsx page callback must fail without the bridge',
    );
    await assert.rejects(
      vm.runInContext(`(${String(tsxFramesShape)})(2)`, bare),
      /__name is not defined/u,
      'a frames-style callback must fail without the bridge even with a function declaration',
    );
    assert.throws(
      () => vm.runInContext(`(${String(legacyInlineBridge)})()`, bare),
      /__name is not defined/u,
      'the previous inline arrow bridge must fail before it can define __name',
    );
  }
  const scripts: RecordedInitScript[] = [];
  const target: RecordedContext = {
    scripts,
    async addInitScript(script: { content: string }): Promise<unknown> {
      scripts.push(script);
      return undefined;
    },
  };
  await installTsxEvaluationBridge(target);
  ok(scripts.length === 1 && scripts[0]?.content === TSX_EVALUATION_BRIDGE_SOURCE, 'bridge must register one raw script');
  for (const script of scripts) vm.runInContext(script.content, bare);
  ok(vm.runInContext('typeof globalThis.__name', bare) === 'function', 'bridge must define __name in the browser realm');
  ok(
    vm.runInContext('(() => { const probe = { a: 1 }; return globalThis.__name(probe) === probe; })()', bare) === true,
    '__name must be an identity function',
  );
  ok(
    vm.runInContext(
      '(() => { const d = Object.getOwnPropertyDescriptor(globalThis, "__name"); return d !== undefined && d.configurable === true && d.writable === true; })()',
      bare,
    ) === true,
    '__name descriptor must stay configurable and writable',
  );
  ok(vm.runInContext(`(${NAMED_PAYLOAD})(41)`, bare) === 42, 'bridged named callback must run');
  ok(vm.runInContext(`(${String(tsxArrowCallback)})(41)`, bare) === 42, 'bridged tsx arrow callback must run');
  ok(vm.runInContext(`(${String(tsxDeclarationCallback)})(41)`, bare) === 42, 'bridged tsx declaration callback must run');
  ok((await vm.runInContext(`(${String(tsxFramesShape)})(2)`, bare)) === 0, 'bridged frames-style callback must run');
});

registry.invariant('ui-settings-context-bridge-single-source', async () => {
  const received: Array<{ readonly locale?: string }> = [];
  const created = recordedContext();
  const context = await createSettingsContext(
    {
      async newContext(options?: { readonly locale?: string }): Promise<RecordedContext> {
        if (options !== undefined) received.push(options);
        return created;
      },
    },
    { locale: 'zh-CN' },
  );
  ok(context === created, 'createSettingsContext must return the created context');
  ok(received.length === 1 && received[0]?.locale === 'zh-CN', 'createSettingsContext must forward options');
  ok(created.scripts.length === 1, 'createSettingsContext must install the bridge once');
  const uiSettings = readFileSync(join(ROOT, 'e2e', 'ui-settings.ts'), 'utf8');
  const behavior = readFileSync(join(ROOT, 'e2e', 'ui-settings-behavior.ts'), 'utf8');
  ok(!/\bnewContext\s*\(/u.test(uiSettings), 'ui-settings.ts must create every context through createSettingsContext');
  ok(!uiSettings.includes('addInitScript'), 'ui-settings.ts must not register init scripts inline');
  ok(!uiSettings.includes('__name'), 'ui-settings.ts must not carry its own __name bridge');
  const calls = uiSettings.match(/createSettingsContext\(browser\b/gu) ?? [];
  ok(calls.length >= 4, `expected every context creation to use the helper, found ${calls.length}`);
  ok((behavior.match(/\.addInitScript\(/gu) ?? []).length === 1, 'bridge registration must exist only in installTsxEvaluationBridge');
  ok((behavior.match(/__name/gu) ?? []).length === 1, 'the __name bridge must be defined in one place');
});

registry.invariant('ui-evaluation-bridge-stays-out-of-product', () => {
  const sources = sourceTree(join(ROOT, 'src'));
  ok(sources.length > 0, 'src must contain product sources');
  for (const source of sources) {
    ok(!source.text.includes('__name'), `${source.file} must not reference the test __name bridge`);
    ok(!source.text.includes('addInitScript'), `${source.file} must not register browser init scripts`);
  }
  const build = readFileSync(join(ROOT, 'config', 'tsdown.config.ts'), 'utf8');
  ok(!build.includes('e2e'), 'build config must not include the e2e harness');
  const manifest: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  ok(manifest !== null && typeof manifest === 'object' && 'files' in manifest, 'package.json must declare files');
  const files = manifest.files;
  ok(Array.isArray(files), 'package.json files must be a list');
  for (const entry of files) {
    ok(typeof entry === 'string' && !entry.includes('e2e') && !entry.includes('ui-settings'), 'e2e harness must not ship');
  }
});

registry.invariant('ui-evaluation-bridge-compiled-and-tsx-entries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-reach-bridge-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n', 'utf8');
    const entryTs = join(dir, 'entry.ts');
    writeFileSync(entryTs, ENTRY_FIXTURE, 'utf8');
    const compiled = spawnSync(
      process.execPath,
      [
        join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
        '--ignoreConfig',
        '--target',
        'es2024',
        '--module',
        'esnext',
        '--moduleResolution',
        'bundler',
        '--outDir',
        dir,
        entryTs,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    ok(compiled.status === 0, `tsc compilation failed: ${compiled.stderr}`);
    const entryJs = join(dir, 'entry.js');
    ok(!readFileSync(entryJs, 'utf8').includes('__name('), 'compiled JS must not inject __name calls');

    const tsxPayload = runEntry('tsx', entryTs);
    ok(tsxPayload.arrowResult === 42 && tsxPayload.declarationResult === 42, 'tsx entry callbacks must run in Node');
    ok(tsxPayload.arrow.includes('__name('), 'tsx entry must inject __name into the arrow callback');
    ok(tsxPayload.declaration.includes('__name(step'), 'tsx entry must inject __name into the declaration callback');
    ok(tsxPayload.frames.includes('__name(step'), 'tsx entry must inject __name into the frames callback');
    const tsxBare: Record<string, unknown> = {};
    vm.createContext(tsxBare);
    assert.throws(
      () => vm.runInContext(`(${tsxPayload.arrow})(41)`, tsxBare),
      /__name is not defined/u,
      'tsx entry arrow must fail in a bare page realm without the bridge',
    );
    await assert.rejects(
      vm.runInContext(`(${tsxPayload.frames})(2)`, tsxBare),
      /__name is not defined/u,
      'tsx entry frames must fail in a bare page realm without the bridge',
    );
    vm.runInContext(TSX_EVALUATION_BRIDGE_SOURCE, tsxBare);
    ok(vm.runInContext(`(${tsxPayload.arrow})(41)`, tsxBare) === 42, 'tsx entry arrow must run after the bridge');
    ok(vm.runInContext(`(${tsxPayload.declaration})(41)`, tsxBare) === 42, 'tsx entry declaration must run after the bridge');
    ok((await vm.runInContext(`(${tsxPayload.frames})(2)`, tsxBare)) === 0, 'tsx entry frames must run after the bridge');

    const compiledPayload = runEntry('compiled', entryJs);
    ok(compiledPayload.arrowResult === 42 && compiledPayload.declarationResult === 42, 'compiled entry callbacks must run in Node');
    ok(!compiledPayload.arrow.includes('__name('), 'compiled entry must not inject __name into the arrow callback');
    ok(!compiledPayload.declaration.includes('__name('), 'compiled entry must not inject __name into the declaration callback');
    ok(!compiledPayload.frames.includes('__name('), 'compiled entry must not inject __name into the frames callback');
    const compiledBare: Record<string, unknown> = {};
    vm.createContext(compiledBare);
    ok(vm.runInContext(`(${compiledPayload.arrow})(41)`, compiledBare) === 42, 'compiled entry arrow must run without the bridge');
    ok(
      vm.runInContext(`(${compiledPayload.declaration})(41)`, compiledBare) === 42,
      'compiled entry declaration must run without the bridge',
    );
    ok((await vm.runInContext(`(${compiledPayload.frames})(2)`, compiledBare)) === 0, 'compiled entry frames must run without the bridge');
    vm.runInContext(TSX_EVALUATION_BRIDGE_SOURCE, compiledBare);
    ok(vm.runInContext('typeof globalThis.__name', compiledBare) === 'function', 'bridge must install on compiled pages too');
    ok(
      vm.runInContext(`(${compiledPayload.arrow})(41)`, compiledBare) === 42 &&
        (await vm.runInContext(`(${compiledPayload.frames})(2)`, compiledBare)) === 0,
      'bridge must leave compiled entry results unchanged',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

registry.invariant('ui-smoke-save-waits-for-settlement', async () => {
  const section = settingsSection();
  let release: ((accepted: boolean) => void) | undefined;
  const gate = new Promise<boolean>((settle) => {
    release = settle;
  });
  let firstCall = true;
  const page = await openSettingsPage({
    definition,
    section,
    locale: 'zh',
    formMutate: async () => {
      if (!firstCall) return true;
      firstCall = false;
      return gate;
    },
  });
  let tree = await stageEdit(page);
  ok(saveLabel(tree) === '保存' && saveDisabled(tree) === false, 'staged edit must enable the save button');
  clickNode(saveOf(tree), 'save button must be clickable');
  tree = await page.settle();
  ok(saveLabel(tree) === '保存中…' && saveDisabled(tree) === true, 'an in-flight save disables the button while saving');
  ok(saveDisabled(tree) === true, 'the old waitSaveDisabled predicate matches while the save is still in flight');
  ok(refusalOf(tree) === undefined, 'an in-flight save has no failure banner yet');
  release?.(true);
  tree = await page.settle();
  ok(saveLabel(tree) === '保存' && saveDisabled(tree) === true && refusalOf(tree) === undefined, 'settled save must return to idle');

  const raceSection = settingsSection();
  let holdFirst = true;
  let releaseHeld: ((decide: boolean) => void) | undefined;
  const raceHost = (operations: SettingsOperation[], expectedRevision?: number): boolean | Promise<boolean> => {
    if (holdFirst) {
      holdFirst = false;
      return new Promise<boolean>((settle) => {
        releaseHeld = (decide) => settle(decide && expectedRevision === raceSection.revision);
      });
    }
    return expectedRevision === undefined || expectedRevision === raceSection.revision;
  };
  const options: ClientFixtureOptions = {
    definition,
    section: raceSection,
    locale: 'zh',
    formMutate: raceHost,
  };
  const pageA = await openSettingsPage(options);
  let treeA = await stageEdit(pageA);
  const pageB = await openSettingsPage(options);
  let treeB = await stageEdit(pageB);
  clickNode(saveOf(treeB), 'page B save must be clickable');
  treeB = await pageB.settle();
  ok(saveLabel(treeB) === '保存中…' && saveDisabled(treeB) === true, 'page B save must still be in flight under the old wait');
  clickNode(saveOf(treeA), 'page A save must be clickable');
  treeA = await pageA.settle();
  ok(refusalOf(treeA) === undefined, 'page A winning the race leaves no failure banner, so the conflict wait times out');
  ok(saveDisabled(treeA) === true && saveLabel(treeA) === '保存', 'page A save settles as accepted');
  releaseHeld?.(true);
  treeB = await pageB.settle();
  ok(refusalOf(treeB) !== undefined, 'page B must observe the conflict once its in-flight save settles');

  const orderedSection = settingsSection();
  const orderedOptions: ClientFixtureOptions = {
    definition,
    section: orderedSection,
    locale: 'zh',
    formMutate: revisionHost(orderedSection),
  };
  const orderedA = await openSettingsPage(orderedOptions);
  let orderedTreeA = await stageEdit(orderedA);
  const orderedB = await openSettingsPage(orderedOptions);
  let orderedTreeB = await stageEdit(orderedB);
  clickNode(saveOf(orderedTreeB), 'ordered page B save must be clickable');
  orderedTreeB = await orderedB.settle();
  ok(saveDisabled(orderedTreeB) === true && saveLabel(orderedTreeB) === '保存', 'ordered page B save must settle before page A saves');
  clickNode(saveOf(orderedTreeA), 'ordered page A save must be clickable');
  orderedTreeA = await orderedA.settle();
  ok(refusalOf(orderedTreeA) !== undefined, 'waiting for settlement makes the conflict banner deterministic');
});

registry.invariant('ui-smoke-conflict-undo-single-draft', async () => {
  const faultySection = settingsSection();
  const faultyA = await openSettingsPage({
    definition,
    section: faultySection,
    locale: 'zh',
    formMutate: revisionHost(faultySection),
  });
  let faultyTreeA = faultyA.getTree();
  clickTab(faultyTreeA, '-fast-panel');
  faultyTreeA = await faultyA.settle();
  faultyTreeA = await revealSetting(faultyA, 'fastMaxFallbacks', 'fast');
  changeField(faultyTreeA, 'fastMaxFallbacks', '2');
  faultyTreeA = await faultyA.settle();
  const faultyB = await openSettingsPage({
    definition,
    section: faultySection,
    locale: 'zh',
    formMutate: revisionHost(faultySection),
  });
  let faultyTreeB = await revealSetting(faultyB, 'requestTimeoutMs', 'fast');
  changeField(faultyTreeB, 'requestTimeoutMs', '46000');
  faultyTreeB = await faultyB.settle();
  clickNode(saveOf(faultyTreeB), 'faulty page B save must be clickable');
  faultyTreeB = await faultyB.settle();
  ok(refusalOf(faultyTreeB) === undefined, 'faulty page B save must be accepted');
  clickNode(saveOf(faultyTreeA), 'faulty page A save must be clickable');
  faultyTreeA = await faultyA.settle();
  ok(refusalOf(faultyTreeA) !== undefined, 'faulty page A must show the conflict banner');
  undoField(faultyTreeA, 'fastMaxFallbacks');
  faultyTreeA = await faultyA.settle();
  ok(refusalOf(faultyTreeA) === undefined, 'undo must clear the failure banner');
  ok(fieldValue(faultyTreeA, 'fastMaxFallbacks') === '5', 'undo must restore the stored fallback value');
  ok(saveDisabled(faultyTreeA) === false, 'the leftover searchMode draft keeps Save enabled after undo');

  const cleanSection = settingsSection();
  const cleanA = await openSettingsPage({
    definition,
    section: cleanSection,
    locale: 'zh',
    formMutate: revisionHost(cleanSection),
  });
  let cleanTreeA = cleanA.getTree();
  clickTab(cleanTreeA, '-fast-panel');
  cleanTreeA = await cleanA.settle();
  clickNode(saveOf(cleanTreeA), 'clean mode save must be clickable');
  cleanTreeA = await cleanA.settle();
  ok(saveDisabled(cleanTreeA) === true && refusalOf(cleanTreeA) === undefined, 'saving the mode must leave no draft');
  cleanTreeA = await revealSetting(cleanA, 'fastMaxFallbacks', 'fast');
  changeField(cleanTreeA, 'fastMaxFallbacks', '2');
  cleanTreeA = await cleanA.settle();
  const cleanB = await openSettingsPage({
    definition,
    section: cleanSection,
    locale: 'zh',
    formMutate: revisionHost(cleanSection),
  });
  let cleanTreeB = await revealSetting(cleanB, 'requestTimeoutMs', 'fast');
  changeField(cleanTreeB, 'requestTimeoutMs', '46000');
  cleanTreeB = await cleanB.settle();
  clickNode(saveOf(cleanTreeB), 'clean page B save must be clickable');
  cleanTreeB = await cleanB.settle();
  ok(refusalOf(cleanTreeB) === undefined, 'clean page B save must be accepted');
  clickNode(saveOf(cleanTreeA), 'clean page A save must be clickable');
  cleanTreeA = await cleanA.settle();
  ok(refusalOf(cleanTreeA) !== undefined, 'clean page A must show the conflict banner');
  undoField(cleanTreeA, 'fastMaxFallbacks');
  cleanTreeA = await cleanA.settle();
  ok(refusalOf(cleanTreeA) === undefined, 'clean undo must clear the failure banner');
  ok(fieldValue(cleanTreeA, 'fastMaxFallbacks') === '5', 'clean undo must restore the stored fallback value');
  ok(saveDisabled(cleanTreeA) === true, 'with only the target draft staged the undo must disable Save');
});

await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
