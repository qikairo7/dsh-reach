import type { CallAnnotation } from '../callAnnotationTypes.ts';
import { BACKENDS } from './catalog.ts';
import type { LocaleText } from './host.ts';

const PROVIDER_NAMES: Record<string, string> = {
  ...Object.fromEntries(BACKENDS.map((b) => [b.id, b.labelKey])),
  'zhihu-site': 'annProviderZhihuSite',
  fxembed: 'annProviderFxEmbed',
  direct: 'annProviderDirect',
};
for (const b of BACKENDS) for (const p of b.providers) PROVIDER_NAMES[p] ??= b.labelKey;

export function annotationProviderLabel(id: string, t: LocaleText): string {
  const key = PROVIDER_NAMES[id];
  return key === undefined ? t('annProviderUnknown') : t(key);
}

export function formatCallAnnotation(annotation: CallAnnotation, t: LocaleText): string {
  const names = annotation.providers.map((id) => annotationProviderLabel(id, t));
  const providers = names.slice(0, 2).join(' · ') + (names.length > 2 ? ` +${names.length - 2}` : '');
  if (annotation.outcome === 'failed') {
    if (annotation.blocked || annotation.reason === 'blocked') return t('annBlockedShort');
    return providers === '' ? t('annFailedShort') : t('annFailedWithProvider', { provider: providers });
  }
  if (annotation.outcome === 'empty') return t('annEmptyShort');
  let base = '';
  if (annotation.statusCode !== undefined) {
    const source = providers === '' ? t('annProviderDirect') : providers;
    base = t('annFetchSummary', { providers: source, status: annotation.statusCode });
  } else if (names.length > 0) {
    base = annotation.sources === undefined ? providers : t('annSearchSummary', { providers, count: annotation.sources });
  } else {
    base = t('annDone');
  }
  const extras: string[] = [];
  if (annotation.cached) extras.push(t('annCachedShort'));
  if (annotation.fallbacks > 0) extras.push(t('annFallbackCount', { count: annotation.fallbacks }));
  return extras.length > 0 ? `${base} · ${extras.join(' · ')}` : base;
}
