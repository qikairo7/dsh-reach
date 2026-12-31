import { expect } from 'e2e';
import { dshTest, openDshSettings } from './support/dsh.ts';

dshTest.describe('工具调用注记组件', () => {
  dshTest('在宿主插槽渲染脱敏注记并忽略无关工具', async ({ app, browser, dsh, screen }) => {
    await browser.addInitScript(() => {
      type Component = (props: Record<string, unknown>) => unknown;
      type ReactLike = {
        createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown;
        Fragment: unknown;
        useState(value: number): [number, (next: number) => void];
        useEffect(run: () => () => void, deps: unknown[]): void;
      };
      const captured: Record<string, Component> = {};
      const listeners = new Set<() => void>();
      let hostReact: ReactLike | undefined;
      const responses: Record<string, unknown> = {
        call_search: {
          version: 1,
          capability: 'search',
          outcome: 'succeeded',
          cached: false,
          searches: 1,
          fetches: 0,
          sources: 3,
          providers: ['Tavily'],
          fallbacks: 0,
        },
        call_fetch: {
          version: 1,
          capability: 'fetch',
          outcome: 'succeeded',
          cached: true,
          statusCode: 200,
          providers: ['Firecrawl'],
          fallbacks: 0,
        },
        call_blocked: {
          version: 1,
          capability: 'fetch',
          outcome: 'failed',
          blocked: true,
          cached: false,
          providers: [],
          fallbacks: 0,
        },
      };
      const originalFetch = globalThis.fetch.bind(globalThis);
      globalThis.fetch = (async (input: string | URL | { url: string }, init?: { body?: unknown }) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/api/dsh-reach/call-annotation') && typeof init?.body === 'string') {
          const callId = String((JSON.parse(init.body) as { callId?: unknown }).callId);
          return new Response(JSON.stringify({ ok: true, annotation: responses[callId] ?? null }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return originalFetch(input as string | URL, init as never);
      }) as typeof fetch;
      Object.defineProperty(globalThis, '__ModuleLoader__', {
        configurable: true,
        set(loader: { load(registration: { id: string; factory(require: unknown): { apply(ctx: unknown): void } }): void }) {
          const observePlugin = (registration: { id: string; factory(require: unknown): { apply(ctx: unknown): void } }) => {
            const factory = registration.factory;
            registration.factory = (require) => {
              const plugin = factory((id: string) => {
                const mod = (require as (name: string) => unknown)(id) as ReactLike;
                if (mod && typeof mod.createElement === 'function') hostReact = mod;
                return mod;
              });
              const apply = plugin.apply.bind(plugin);
              plugin.apply = (ctx: Record<string, unknown>) => {
                const targetSlots = ctx.slots as {
                  register(spec: Record<string, unknown>, component: Component): void;
                  inject(name: string, run: () => void): void;
                };
                const slotsProxy = new Proxy(targetSlots, {
                  get(target, prop, receiver) {
                    if (prop === 'inject') {
                      return (name: string, run: () => void) => {
                        if (name === 'tool.call.annotation') {
                          run();
                          return undefined;
                        }
                        return target.inject(name, run);
                      };
                    }
                    if (prop === 'register') {
                      return (spec: Record<string, unknown>, component: Component) => {
                        if (spec.name === 'tool.call.annotation') {
                          captured.annotation = component;
                          for (const listener of listeners) listener();
                          return undefined;
                        }
                        if (spec.name === 'plugins.bundle.config') {
                          const Wrapped = (props: Record<string, unknown>) => {
                            const react = hostReact as ReactLike;
                            const [, setTick] = react.useState(0);
                            react.useEffect(() => {
                              const update = () => setTick(Date.now());
                              listeners.add(update);
                              if (captured.annotation !== undefined) update();
                              return () => {
                                listeners.delete(update);
                              };
                            }, []);
                            const Annotation = captured.annotation as Component;
                            if (Annotation === undefined) return component(props);
                            return react.createElement(
                              react.Fragment,
                              null,
                              component(props),
                              react.createElement(
                                'div',
                                { 'data-test-annotations': 'true' },
                                react.createElement(Annotation, { key: 'a', callId: 'call_search', toolName: 'web_search' }),
                                react.createElement(Annotation, { key: 'b', callId: 'call_fetch', toolName: 'web_fetch' }),
                                react.createElement(Annotation, { key: 'c', callId: 'call_blocked', toolName: 'web_fetch' }),
                                react.createElement(Annotation, { key: 'd', callId: 'call_other', toolName: 'bash' }),
                                react.createElement(Annotation, { key: 'e' }),
                              ),
                            );
                          };
                          return target.register(spec, Wrapped as Component);
                        }
                        return target.register(spec, component);
                      };
                    }
                    const value = Reflect.get(target, prop, receiver);
                    return typeof value === 'function' ? value.bind(target) : value;
                  },
                });
                return apply(
                  new Proxy(ctx, {
                    get(target, prop, receiver) {
                      if (prop === 'slots') return slotsProxy;
                      return Reflect.get(target, prop, receiver);
                    },
                  }),
                );
              };
              return plugin;
            };
          };
          type LoaderShape = { load(registration: { id: string; factory(require: unknown): { apply(ctx: unknown): void } }): void };
          let currentLoad: LoaderShape['load'] = loader.load.bind(loader);
          const wrappedLoad = (registration: { id: string; factory(require: unknown): { apply(ctx: unknown): void } }) => {
            if (registration.id === '@qikairo7/dsh-reach') observePlugin(registration);
            currentLoad(registration);
          };
          Object.defineProperty(loader, 'load', {
            configurable: true,
            get: () => wrappedLoad,
            set(next: LoaderShape['load']) {
              currentLoad = next;
            },
          });
          Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, writable: true, value: loader });
        },
      });
    });
    await openDshSettings(app, screen, dsh);
    const annotations = browser.locator('[data-reach-annotation]');
    await expect(annotations).toHaveCount(3, { timeout: 20_000 });
    const texts = await annotations.allTextContents();
    expect(texts.some((text) => text.includes('3') && text.includes('Tavily'))).toBe(true);
    expect(texts.some((text) => text.includes('HTTP 200'))).toBe(true);
    expect(texts.some((text) => text.includes('已拦截') || text.includes('Blocked'))).toBe(true);
    expect(texts.every((text) => !/typescriptlang\.org/u.test(text))).toBe(true);
    const styles = await browser.evaluate<Array<{ fontSize: string; lineHeight: string; marginInlineStart: string }>>(() => {
      const page = globalThis as unknown as {
        document: { querySelectorAll(selector: string): ArrayLike<unknown> };
        getComputedStyle(node: unknown): { fontSize: string; lineHeight: string; marginInlineStart: string };
      };
      return Array.from(page.document.querySelectorAll('[data-reach-annotation]')).map((node) => {
        const style = page.getComputedStyle(node);
        return { fontSize: style.fontSize, lineHeight: style.lineHeight, marginInlineStart: style.marginInlineStart };
      });
    });
    expect(styles).toEqual([
      { fontSize: '12px', lineHeight: '18px', marginInlineStart: '8px' },
      { fontSize: '12px', lineHeight: '18px', marginInlineStart: '8px' },
      { fontSize: '12px', lineHeight: '18px', marginInlineStart: '8px' },
    ]);
  });
});
