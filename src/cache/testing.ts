import type { AppCache } from './app-cache.service.js';
import { CACHE_SCHEMA_VERSION } from './app-cache.service.js';

/**
 * In-memory AppCache for unit tests: same key, generation and wrap semantics,
 * with spies on every method and the backing Map exposed as `store`.
 */
export function memoryAppCache() {
  const store = new Map<string, unknown>();
  let bumps = 0;
  const cache = {
    store,
    key: vi.fn((...parts: (string | number)[]) =>
      [CACHE_SCHEMA_VERSION, ...parts].join(':'),
    ),
    get: vi.fn(async (k: string) => store.get(k)),
    set: vi.fn(async (k: string, v: unknown) => {
      store.set(k, v);
    }),
    del: vi.fn(async (...keys: string[]) => {
      for (const k of keys) store.delete(k);
    }),
    wrap: vi.fn(async (k: string, load: () => Promise<unknown>) => {
      if (store.has(k)) return store.get(k);
      const v = await load();
      store.set(k, v);
      return v;
    }),
    generation: vi.fn(
      async (scope: string) =>
        (store.get(`${CACHE_SCHEMA_VERSION}:gen:${scope}`) as string) ?? '0',
    ),
    bump: vi.fn(async (scope: string) => {
      store.set(`${CACHE_SCHEMA_VERSION}:gen:${scope}`, `g${++bumps}`);
    }),
    status: vi.fn(() => ({
      backend: 'memory' as const,
      healthy: true,
      lastError: null,
      lastErrorAt: null,
    })),
    ping: vi.fn(async () => true),
  };
  return cache as typeof cache & AppCache;
}
