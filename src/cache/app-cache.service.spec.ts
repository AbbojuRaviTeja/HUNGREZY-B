import type { Cache } from '@nestjs/cache-manager';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import {
  AppCache,
  CACHE_COOL_DOWN_MS,
  CACHE_SCHEMA_VERSION,
} from './app-cache.service.js';

function setup(store: Partial<Cache>) {
  const config = {
    get: (key: keyof Env) =>
      ({ CACHE_OP_TIMEOUT_MS: 30, REDIS_URL: 'redis://x' })[key as string],
  } as unknown as ConfigService<Env, true>;
  return new AppCache(store as Cache, config);
}

describe('AppCache', () => {
  it('versions every key', () => {
    const cache = setup({});
    expect(cache.key('rec', 'u1')).toBe(`${CACHE_SCHEMA_VERSION}:rec:u1`);
  });

  it('fails open: errors and hangs are misses, writes are skipped', async () => {
    const broken = setup({
      get: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      set: vi.fn(() => new Promise<never>(() => undefined)), // hangs forever
      mdel: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    const load = vi.fn().mockResolvedValue({ fresh: true });
    const started = Date.now();
    await expect(broken.wrap('k', load)).resolves.toEqual({ fresh: true });
    await expect(broken.del('a', 'b')).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(500); // bounded by the 30 ms timeout
    expect(load).toHaveBeenCalledTimes(1);
    expect(broken.status()).toMatchObject({
      backend: 'redis',
      healthy: false,
      lastError: expect.stringMatching(/ECONNREFUSED|timed out/),
    });
    expect(await broken.ping()).toBe(false);
  });

  it('bumping a generation changes it, so dependent keys are unreachable', async () => {
    const data = new Map<string, unknown>();
    const cache = setup({
      get: vi.fn(async (k: string) => data.get(k)) as Cache['get'],
      set: vi.fn(async (k: string, v: unknown) => {
        data.set(k, v);
        return v;
      }) as Cache['set'],
    });
    expect(await cache.generation('recs:user:u1')).toBe('0');
    await cache.bump('recs:user:u1');
    const g1 = await cache.generation('recs:user:u1');
    await cache.bump('recs:user:u1');
    const g2 = await cache.generation('recs:user:u1');
    expect(g1).not.toBe('0');
    expect(g2).not.toBe(g1);
    expect(await cache.ping()).toBe(true);
    expect(cache.status().healthy).toBe(true);
  });

  it('skips reads for a cool-down after a failure, but never invalidations', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const get = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      const set = vi.fn().mockResolvedValue(undefined);
      const mdel = vi.fn().mockResolvedValue(undefined);
      const cache = setup({ get, set, mdel } as Partial<Cache>);
      expect(await cache.get('a')).toBeUndefined();
      expect(get).toHaveBeenCalledTimes(1);

      // In the cool-down: reads and fills don't touch the store...
      expect(await cache.get('a')).toBeUndefined();
      await cache.set('a', 1);
      expect(get).toHaveBeenCalledTimes(1);
      expect(set).not.toHaveBeenCalled();
      // ...but invalidations still go through.
      await cache.bump('recs:user:u1');
      await cache.del('k');
      expect(set).toHaveBeenCalledTimes(1);
      expect(mdel).toHaveBeenCalledWith(['k']);

      // After the cool-down the next read probes the store again.
      vi.setSystemTime(Date.now() + CACHE_COOL_DOWN_MS + 1);
      await cache.get('a');
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
