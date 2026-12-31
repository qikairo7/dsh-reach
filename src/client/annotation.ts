import {
  CALL_ANNOTATION_PATH,
  type CallAnnotation,
  type CallAnnotationSlotProps,
  type CallAnnotationStep,
} from '../callAnnotationTypes.ts';
import type { HostReact, LocaleText, RenderNode } from './host.ts';
import { annotationProviderLabel, formatCallAnnotation } from './annotation-format.ts';

const REASON_KEYS: Record<string, string> = {
  'rate-limit': 'annReasonRateLimit',
  quota: 'annReasonQuota',
  auth: 'annReasonAuth',
  'bot-wall': 'annReasonBotWall',
  network: 'annReasonNetwork',
  timeout: 'annReasonTimeout',
  'invalid-response': 'annReasonInvalidResponse',
  'empty-result': 'annReasonEmptyResult',
  blocked: 'annReasonBlocked',
  unavailable: 'annReasonUnavailable',
  cooldown: 'annReasonCooldown',
  aborted: 'annReasonAborted',
  'provider-error': 'annReasonProviderError',
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown) => v === undefined || typeof v === 'number';
const isBool = (v: unknown) => v === undefined || typeof v === 'boolean';
const isCap = (v: unknown) => v === 'search' || v === 'fetch';

const SAFE_PROVIDER_ID = /^[a-z0-9-]{1,32}$/u;
const REASON_SET = new Set(Object.keys(REASON_KEYS));
const validReason = (v: unknown): boolean => v === undefined || (typeof v === 'string' && REASON_SET.has(v));

function validStep(v: unknown): v is CallAnnotationStep {
  if (!isObj(v)) return false;
  return (
    typeof v.provider === 'string' &&
    SAFE_PROVIDER_ID.test(v.provider) &&
    isCap(v.capability) &&
    typeof v.status === 'string' &&
    (v.status === 'used' || v.status === 'failed' || v.status === 'empty' || v.status === 'skipped') &&
    validReason(v.reason) &&
    isNum(v.httpStatus)
  );
}

const isStepArray = (v: unknown): v is CallAnnotationStep[] => Array.isArray(v) && v.every(validStep);

function validAnnotation(value: unknown): CallAnnotation | null {
  if (!isObj(value)) return null;
  if (
    value.version !== 1 ||
    !isCap(value.capability) ||
    !['succeeded', 'empty', 'failed'].includes(String(value.outcome)) ||
    typeof value.cached !== 'boolean' ||
    typeof value.fallbacks !== 'number' ||
    !Array.isArray(value.providers) ||
    !value.providers.every((p) => typeof p === 'string') ||
    !isNum(value.searches) ||
    !isNum(value.fetches) ||
    !isNum(value.sources) ||
    !isNum(value.statusCode) ||
    !isBool(value.blocked) ||
    !validReason(value.reason) ||
    (value.steps !== undefined && !isStepArray(value.steps))
  ) {
    return null;
  }
  return {
    version: 1,
    capability: value.capability === 'search' ? 'search' : 'fetch',
    outcome: value.outcome === 'succeeded' ? 'succeeded' : value.outcome === 'empty' ? 'empty' : 'failed',
    cached: value.cached === true,
    fallbacks: typeof value.fallbacks === 'number' ? value.fallbacks : 0,
    providers: (value.providers as readonly unknown[]).filter((p): p is string => typeof p === 'string' && SAFE_PROVIDER_ID.test(p)),
    ...(typeof value.blocked === 'boolean' ? { blocked: value.blocked } : {}),
    ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
    ...(typeof value.searches === 'number' ? { searches: value.searches } : {}),
    ...(typeof value.fetches === 'number' ? { fetches: value.fetches } : {}),
    ...(typeof value.sources === 'number' ? { sources: value.sources } : {}),
    ...(typeof value.statusCode === 'number' ? { statusCode: value.statusCode } : {}),
    ...(value.steps !== undefined && isStepArray(value.steps) ? { steps: value.steps } : {}),
  };
}

async function requestAnnotation(callId: string, signal: AbortSignal): Promise<CallAnnotation | null> {
  try {
    const response = await fetch(CALL_ANNOTATION_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    if (!response.ok) return null;
    return validAnnotation(((await response.json()) as { annotation?: unknown } | null)?.annotation);
  } catch {
    return null;
  }
}

function stepDetail(step: CallAnnotationStep, t: LocaleText): string {
  if (step.status === 'used') return t('annUsedDetail');
  const key = step.reason === undefined ? undefined : REASON_KEYS[step.reason];
  const base = key === undefined ? t('annNotUsedDetail') : t(key);
  return step.httpStatus === undefined ? base : `${base} · HTTP ${step.httpStatus}`;
}

function popoverStyle(rect: { bottom: number; top: number; left: number }, height = 260): Record<string, string> {
  const width = Math.min(360, Math.max(240, window.innerWidth - 32));
  const left = Math.max(16, Math.min(rect.left, window.innerWidth - width - 16));
  const below = rect.bottom + 8;
  const top = below + height <= window.innerHeight - 16 ? below : Math.max(16, rect.top - height - 8);
  return {
    position: 'fixed',
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    zIndex: '10000',
  };
}

export function createAnnotationView(react: HostReact, t: LocaleText): (props: Record<string, unknown>) => RenderNode {
  const h = react.createElement.bind(react) as HostReact['createElement'];
  return function Annotation(props: Record<string, unknown>) {
    const owner = (props.callId ? props : (props.owner as CallAnnotationSlotProps | undefined)) as CallAnnotationSlotProps | undefined;
    const callId = typeof owner?.callId === 'string' ? owner.callId : '';
    const toolName = typeof owner?.toolName === 'string' ? owner.toolName : '';
    const tracked = toolName === 'web_search' || toolName === 'web_fetch' || toolName === 'run_code';
    const [annotation, setAnnotation] = react.useState<CallAnnotation | null>(null);
    const [open, setOpen] = react.useState(false);
    const [pos, setPos] = react.useState<{ bottom: number; top: number; left: number; height?: number } | null>(null);
    const btnRef = react.useRef ? react.useRef<HTMLButtonElement | null>(null) : { current: null as HTMLButtonElement | null };
    react.useEffect(() => {
      let active = true;
      setAnnotation(null);
      setOpen(false);
      if (callId === '' || !tracked) return undefined;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let done = false;
      const delays = [0, 400, 1000, 2000, 3000, 5000, 8000, 12000];
      const schedule = (index: number) => {
        if (!active || done || index >= delays.length) return;
        timer = setTimeout(() => {
          if (!active || done) return;
          void requestAnnotation(callId, controller.signal).then((next) => {
            if (!active || done) return;
            if (next === null) schedule(index + 1);
            else {
              done = true;
              setAnnotation(next);
            }
          });
        }, delays[index]);
      };
      schedule(0);
      return () => {
        active = false;
        controller.abort();
        if (timer !== undefined) clearTimeout(timer);
      };
    }, [callId, toolName]);
    react.useEffect(() => {
      if (!open) return undefined;
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          setOpen(false);
          btnRef.current?.focus();
        }
      };
      const onDocClick = (event: MouseEvent) => {
        const target = event.target as Element | null;
        if (target === null || target.closest('.dshws-call-annotation') === null) setOpen(false);
      };
      document.addEventListener('keydown', onKey);
      document.addEventListener('click', onDocClick);
      return () => {
        document.removeEventListener('keydown', onKey);
        document.removeEventListener('click', onDocClick);
      };
    }, [open]);
    if (annotation === null) return null;
    const summary = formatCallAnnotation(annotation, t);
    if (summary === '') return null;
    const kindLabel =
      annotation.searches !== undefined
        ? t('annToolsLabel')
        : annotation.capability === 'search'
          ? t('annSearchLabel')
          : t('annFetchLabel');
    const outcomeLabel =
      annotation.outcome === 'succeeded'
        ? t('annCompleted')
        : annotation.outcome === 'empty'
          ? t('annNoResults')
          : annotation.blocked || annotation.reason === 'blocked'
            ? t('annBlockedLabel')
            : t('annFailedLabel');
    const panelId = `reach-ann-${callId.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    const meta = [
      annotation.cached ? t('annCacheHit') : '',
      annotation.sources !== undefined && annotation.outcome === 'succeeded' ? t('annSourcesCount', { count: annotation.sources }) : '',
      annotation.statusCode !== undefined && annotation.outcome === 'succeeded' ? `HTTP ${annotation.statusCode}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const steps = annotation.steps ?? [];
    const reasonKey = annotation.reason === undefined ? undefined : REASON_KEYS[annotation.reason];
    return h(
      'span',
      { className: 'dshws-call-annotation', 'data-reach-annotation': true, 'data-outcome': annotation.outcome },
      h(
        'button',
        {
          type: 'button',
          ref: btnRef,
          className: 'dshws-annotation-trigger',
          'aria-expanded': open ? 'true' : 'false',
          'aria-controls': panelId,
          'aria-haspopup': 'dialog',
          onClick: (event: {
            currentTarget?: { getBoundingClientRect(): { bottom: number; top?: number; left: number; right: number } };
            preventDefault?: () => void;
            stopPropagation?: () => void;
          }) => {
            event.preventDefault?.();
            event.stopPropagation?.();
            const rect = event.currentTarget?.getBoundingClientRect();
            if (rect) setPos({ bottom: rect.bottom, top: rect.top ?? rect.bottom, left: rect.left, height: 280 });
            setOpen(!open);
          },
        },
        h(
          'span',
          { className: 'dshws-annotation-label' },
          h('span', { className: 'dshws-annotation-dot', 'data-outcome': annotation.outcome, 'aria-hidden': 'true' }),
          h('span', { className: 'dshws-annotation-text' }, summary),
          h(
            'span',
            { className: 'dshws-annotation-chevron', 'aria-hidden': 'true' },
            h(
              'svg',
              {
                width: 12,
                height: 12,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 2,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                style: { transform: open ? 'rotate(180deg)' : 'none', display: 'block' },
              },
              h('path', { d: 'm6 9 6 6 6-6' }),
            ),
          ),
        ),
      ),
      open && pos
        ? h(
            'div',
            { id: panelId, role: 'dialog', 'aria-label': kindLabel, className: 'dshws-annotation-popover', style: popoverStyle(pos) },
            h(
              'div',
              { className: 'dshws-annotation-card' },
              h(
                'div',
                { className: 'dshws-annotation-card-head' },
                h('strong', { className: 'dshws-annotation-title' }, kindLabel),
                h('span', { className: 'dshws-annotation-outcome', 'data-outcome': annotation.outcome }, outcomeLabel),
              ),
              annotation.outcome === 'failed' && reasonKey !== undefined
                ? h('p', { className: 'dshws-annotation-reason' }, t(reasonKey))
                : null,
              meta !== '' ? h('p', { className: 'dshws-annotation-meta' }, meta) : null,
              steps.length === 0 && annotation.cached ? h('p', { className: 'dshws-annotation-meta' }, t('annNoNewRequest')) : null,
              steps.length === 0 && annotation.outcome !== 'failed' && !annotation.cached
                ? h(
                    'p',
                    { className: 'dshws-annotation-meta' },
                    t('annToolBreakdown', { search: annotation.searches ?? 0, fetch: annotation.fetches ?? 0 }),
                  )
                : null,
              steps.length === 0 && annotation.outcome === 'failed' && !reasonKey
                ? h('p', { className: 'dshws-annotation-meta' }, t('annFailedNoDetail'))
                : null,
              steps.length > 0
                ? h(
                    'div',
                    { className: 'dshws-annotation-steps' },
                    ...steps.map((step, index) =>
                      h(
                        'div',
                        { key: `${step.provider}-${index}`, className: 'dshws-step-row', 'data-step-status': step.status },
                        h(
                          'span',
                          { className: 'dshws-step-mark', 'aria-hidden': 'true' },
                          step.status === 'used' ? '✓' : step.status === 'skipped' ? '–' : '×',
                        ),
                        h('span', { className: 'dshws-step-provider' }, annotationProviderLabel(step.provider, t)),
                        h('span', { className: 'dshws-step-detail' }, stepDetail(step, t)),
                      ),
                    ),
                  )
                : null,
              h('p', { className: 'dshws-annotation-footnote' }, t('annFootnote')),
            ),
          )
        : null,
    );
  };
}
