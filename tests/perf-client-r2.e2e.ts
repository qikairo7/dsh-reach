import { expect, test } from 'e2e';
import { BACKENDS, SETTINGS_UI, rowOf } from '../src/client/catalog.ts';
import { applyKeyPlan, createDraft, keyRefsFor, readCredentialStatus, referenceOf, slotCount } from '../src/client/draft.ts';
import type { ConfigForm, PluginCtx } from '../src/client/host.ts';

const configuredValues = Object.fromEntries([
  ...BACKENDS.filter((backend) => backend.refKey !== null).map((backend) => [backend.refKey, `KEY_${backend.id}`]),
  ['searchMode', 'auto'],
  ['fetchMode', 'direct'],
  ['qualityMaxEngines', 3],
]);

const makeScope = (values: Record<string, unknown> = configuredValues): ConfigForm => ({
  getSnapshot: () => ({ status: 'ready', value: values, base: values, user: values, revision: 1, writable: true }),
  subscribe: () => () => {},
  mutate: async () => true,
});

test.describe('设置页客户端渲染派生性能', { platforms: ['node'], tags: ['perf-client'] }, () => {
  test('每轮渲染派生只读取一次宿主快照并复用设置行索引', () => {
    let snapshots = 0;
    const values = { ...configuredValues };
    const scope: ConfigForm = {
      ...makeScope(values),
      getSnapshot: () => {
        snapshots += 1;
        return { status: 'ready', value: values, base: values, user: values, revision: 1, writable: true };
      },
    };
    const draft = createDraft(scope);
    const initialSnapshots = snapshots;
    const start = performance.now();
    let checksum = 0;
    for (let iteration = 0; iteration < 100; iteration += 1) {
      draft.beginRender();
      for (const row of SETTINGS_UI) checksum += String(draft.field(row.key).value ?? '').length;
      for (const backend of BACKENDS) checksum += referenceOf(backend, draft).length;
      checksum += draft.shell().dirty ? 1 : 0;
      checksum += draft.keyPlan().writes.length;
    }
    const elapsed = performance.now() - start;

    expect(checksum).toBeGreaterThan(0);
    expect(snapshots - initialSnapshots).toBe(100);
    for (const row of SETTINGS_UI) expect(rowOf(row.key)).toBe(row);
    expect(elapsed).toBeLessThan(250);
  });

  test('凭据读取覆盖全部来源与槽位且只读批次并发', async () => {
    const draft = createDraft(makeScope());
    const calls: string[][] = [];
    let active = 0;
    let maxActive = 0;
    const ctx = {
      remote: {
        credentials: {
          describe: async (refs: string[]) => {
            calls.push(refs);
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise((resolve) => setTimeout(resolve, 2));
            active -= 1;
            return { ok: true, value: Object.fromEntries(refs.map((ref) => [ref, { configured: true }])) };
          },
        },
      },
    } as unknown as PluginCtx;

    const result = await readCredentialStatus(ctx, draft);

    expect(result.failed).toBe(false);
    expect(calls.flat()).toHaveLength(BACKENDS.filter((backend) => backend.refKey !== null).length * keyRefsFor('KEY').length);
    expect(Object.keys(result.status)).toHaveLength(calls.flat().length);
    expect(calls).toHaveLength(2);
    expect(maxActive).toBe(2);
    expect(slotCount(BACKENDS[0]!, referenceOf(BACKENDS[0]!, draft), result.status, {})).toBe(8);
  });

  test('凭据批次失败与拒绝保持原有错误语义', async () => {
    const draft = createDraft(makeScope());
    for (const mode of ['throw', 'refuse'] as const) {
      const ctx = {
        remote: {
          credentials: {
            describe: async (refs: string[]) => {
              if (refs.includes('KEY_crawl4ai_5')) {
                if (mode === 'throw') throw new Error('credential service disconnected');
                return { ok: false };
              }
              return { ok: true, value: Object.fromEntries(refs.map((ref) => [ref, { configured: true }])) };
            },
          },
        },
      } as unknown as PluginCtx;
      const result = await readCredentialStatus(ctx, draft);
      expect(result.failed).toBe(true);
      expect(Object.keys(result.status)).toHaveLength(60);
      expect(result.status.KEY_crawl4ai_5).toBeUndefined();
    }
  });

  test('字段缓存随编辑、撤销与宿主更新保持一致', async () => {
    let values: Record<string, unknown> = { ...configuredValues };
    let revision = 1;
    const operations: unknown[] = [];
    const scope: ConfigForm = {
      getSnapshot: () => ({ status: 'ready', value: values, base: values, user: values, revision, writable: true }),
      subscribe: () => () => {},
      mutate: async (next, expectedRevision) => {
        operations.push([next, expectedRevision]);
        values = { ...values, qualityMaxEngines: 5 };
        revision += 1;
        return true;
      },
    };
    const draft = createDraft(scope);
    draft.beginRender();
    const initial = draft.field('qualityMaxEngines');
    expect(initial.value).toBe('3');
    expect(draft.field('qualityMaxEngines')).toBe(initial);

    draft.edit('qualityMaxEngines', '4');
    expect(draft.field('qualityMaxEngines').value).toBe('4');
    expect(draft.shell().dirty).toBe(true);
    draft.undo('qualityMaxEngines');
    expect(draft.field('qualityMaxEngines').value).toBe('3');

    draft.edit('qualityMaxEngines', '5');
    expect(await draft.save()).toBe('saved');
    expect(operations).toHaveLength(1);
    expect(draft.field('qualityMaxEngines')).toMatchObject({ value: '5', draft: false, stored: '5' });
    expect(draft.shell().dirty).toBe(false);
    expect(draft.field('qualityMaxEngines')).toMatchObject({ value: '5', stored: '5' });
  });

  test('Key 状态缓存随编辑、清除、撤销与丢弃保持一致', () => {
    const draft = createDraft(makeScope());
    const initial = draft.keyState('KEY_zhihu');
    expect(initial).toEqual({ text: '', draft: false, clear: false, invalid: false });
    expect(draft.keyState('KEY_zhihu')).toBe(initial);
    draft.keyEdit('KEY_zhihu', 'first');
    expect(draft.keyState('KEY_zhihu')).toMatchObject({ text: 'first', draft: true, invalid: false });
    draft.keyEdit('KEY_zhihu', 'one two');
    expect(draft.keyState('KEY_zhihu').invalid).toBe(true);
    draft.keyClear('KEY_zhihu');
    expect(draft.keyState('KEY_zhihu')).toMatchObject({ text: '', clear: true, draft: true });
    draft.keyDrop('KEY_zhihu');
    expect(draft.keyState('KEY_zhihu').draft).toBe(false);
    draft.keyEdit('KEY_zhihu', 'second');
    draft.discard();
    expect(draft.keyState('KEY_zhihu')).toEqual(initial);
  });

  test('Key 写入保持串行、回调与 saved 顺序', async () => {
    const writes = Array.from({ length: 8 }, (_, index) => ({ ref: `KEY_${index}`, value: `value-${index}` }));
    const calls: string[] = [];
    const callbacks: string[] = [];
    let active = 0;
    let maxActive = 0;
    const result = await applyKeyPlan(
      writes,
      async (ref) => {
        calls.push(ref);
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, writes.findIndex((write) => write.ref === ref) + 1));
        active -= 1;
        return { ok: true };
      },
      (ref) => callbacks.push(ref),
    );

    expect(result).toEqual({ status: 'saved', saved: writes.map((write) => write.ref) });
    expect(calls).toEqual(writes.map((write) => write.ref));
    expect(callbacks).toEqual(writes.map((write) => write.ref));
    expect(maxActive).toBe(1);
  });

  test('Key 写入失败仍保留此前成功项且后续不再启动', async () => {
    const writes = Array.from({ length: 8 }, (_, index) => ({ ref: `KEY_${index}`, value: `value-${index}` }));
    const calls: string[] = [];
    const callbacks: string[] = [];
    const result = await applyKeyPlan(
      writes,
      async (ref) => {
        calls.push(ref);
        if (ref === 'KEY_2') return { ok: false };
        return { ok: true };
      },
      (ref) => callbacks.push(ref),
    );

    expect(result).toEqual({ status: 'failed', saved: ['KEY_0', 'KEY_1'], failed: 'KEY_2' });
    expect(calls).toEqual(['KEY_0', 'KEY_1', 'KEY_2']);
    expect(callbacks).toEqual(['KEY_0', 'KEY_1']);
  });
});
