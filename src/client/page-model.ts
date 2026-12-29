import { SETTINGS_UI } from './catalog.ts';
import type { BackendRow } from './catalog.ts';
import { isOk, safeCall } from './draft.ts';
import type { Draft } from './draft.ts';
import type { PluginCtx } from './host.ts';
import type { VerifyTarget } from './page-types.ts';

export const SETTINGS_NS = 'web-search-router';
export const QUICK_FIELDS = new Set(['searchMode', 'fetchMode']);

export async function clearCredentialKeys(
  ctx: PluginCtx,
  draft: Draft,
  refs: readonly string[],
  refreshCredentials: () => Promise<void>,
): Promise<boolean> {
  for (const ref of refs) {
    const result = await safeCall(() => ctx.remote.credentials.unset(ref));
    if (!isOk(result)) {
      draft.recordKeyFailure();
      await refreshCredentials();
      return false;
    }
    draft.setCredentialBaseline(ref, false);
    draft.keyDrop(ref);
  }
  return true;
}

export const verifyTargetsOf = (backend: BackendRow): VerifyTarget[] => {
  const rows = SETTINGS_UI.filter((row) => row.group === `backend:${backend.id}`);
  if (backend.special === 'searchMode') {
    return [
      {
        key: `${backend.id}:zhihu:search`,
        providerId: 'zhihu',
        capability: 'search',
        labelKey: 'probeZhihuGlobal',
        enabledKey: 'zhihuSearchEnabled',
      },
      {
        key: `${backend.id}:zhihu-site:search`,
        providerId: 'zhihu-site',
        capability: 'search',
        labelKey: 'probeZhihuSite',
        enabledKey: 'zhihuSearchEnabled',
      },
    ];
  }
  if (backend.capability === 'fetch') {
    return [{ key: `${backend.id}:fetch`, providerId: backend.id, capability: 'fetch', labelKey: 'probeFetch' }];
  }
  const searchRow = rows.find((row) => row.key.endsWith('SearchEnabled'));
  const fetchRow = rows.find((row) => row.key.endsWith('FetchEnabled'));
  const targets: VerifyTarget[] = [];
  if (searchRow !== undefined) {
    targets.push({
      key: `${backend.id}:search`,
      providerId: backend.id,
      capability: 'search',
      labelKey: 'probeSearch',
      enabledKey: searchRow.key,
    });
  }
  if (fetchRow !== undefined) {
    targets.push({
      key: `${backend.id}:fetch`,
      providerId: backend.id,
      capability: 'fetch',
      labelKey: 'probeFetch',
      enabledKey: fetchRow.key,
    });
  }
  return targets.length > 0
    ? targets
    : [{ key: `${backend.id}:search`, providerId: backend.id, capability: 'search', labelKey: 'probeSearch' }];
};
