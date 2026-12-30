import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import type { Env } from '../config/env.js';

/**
 * Bumped when the shape of any cached value changes: every key carries it, so
 * a deploy with a new layout never reads entries written by the old one (they
 * simply expire).
 */
export const CACHE_SCHEMA_VERSION = 'v2';

/**
 * After a failed operation, reads and fills skip the cache for this long, so a
 * dead Redis costs one timeout per cool-down, not one per call. Invalidations
 * (del, bump) and the readiness ping are never skipped: a dropped invalidation
 * could leave a stale ranking in place once the cache recovers.
 */
export const CACHE_COOL_DOWN_MS = 5000;

export interface CacheStatus {
  backend: 'redis' | 'memory';
  healthy: boolean;
  lastError: string | null;
  lastErrorAt: string | null;
}

/**
 * The only way the app talks to the cache. A cache is an optimisation, so it
 * fails OPEN: every operation is bounded by CACHE_OP_TIMEOUT_MS and any error
 * or timeout is treated as a miss (reads) or skipped (writes). Redis going
 * down slows requests to database speed; it never fails them. After a
 * failure, reads and fills skip the cache for CACHE_COOL_DOWN_MS.
 *
 * Generations give cheap, race-free invalidation of a whole family of keys:
 * a key embeds the current generation of its scope (e.g. one user's
 * recommendations), and bumping the generation makes every old key
 * unreachable at once. Old entries are never read again and expire by TTL.
 */
@Injectable()
export class AppCache {
  private readonly logger = new Logger(AppCache.name);
  private readonly timeoutMs: number;
  private readonly backend: 'redis' | 'memory';
  private lastError: { message: string; at: Date } | null = null;
  private lastOk = Date.now();
  private lastLogged = 0;
  private skipUntil = 0;

  constructor(
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    config: ConfigService<Env, true>,
  ) {
    this.timeoutMs = config.get('CACHE_OP_TIMEOUT_MS', { infer: true });
    this.backend = config.get('REDIS_URL', { infer: true })
      ? 'redis'
      : 'memory';
  }

  key(...parts: (string | number)[]): string {
    return [CACHE_SCHEMA_VERSION, ...parts].join(':');
  }

  async get<T>(key: string): Promise<T | undefined> {
    const value = await this.guard(
      () => this.cache.get<T>(key),
      undefined,
      true,
    );
    return value ?? undefined;
  }

  async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
    await this.guard(() => this.cache.set(key, value, ttlMs), undefined, true);
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.guard(() => this.cache.mdel(keys), undefined);
  }

  /** Cache-aside: the cached value, or load() and cache it (unless undefined). */
  async wrap<T>(
    key: string,
    load: () => Promise<T>,
    ttlMs?: number,
  ): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== undefined) return cached;
    const value = await load();
    if (value !== undefined) await this.set(key, value, ttlMs);
    return value;
  }

  /** Current generation of a scope ('0' until the first bump). */
  async generation(scope: string): Promise<string> {
    return (await this.get<string>(this.key('gen', scope))) ?? '0';
  }

  /** Invalidates every key built on the scope's generation. */
  async bump(scope: string): Promise<void> {
    // A random token, not a counter: two instances bumping at once can't
    // collide on the same value, and no atomic increment is needed.
    const next = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
    // Generations outlive the entries they guard (7 days vs minutes).
    await this.guard(
      () => this.cache.set(this.key('gen', scope), next, 7 * 24 * 3600 * 1000),
      undefined,
    );
  }

  status(): CacheStatus {
    const recentError =
      this.lastError !== null && this.lastError.at.getTime() > this.lastOk;
    return {
      backend: this.backend,
      healthy: !recentError,
      lastError: this.lastError?.message ?? null,
      lastErrorAt: this.lastError?.at.toISOString() ?? null,
    };
  }

  /** Round-trip check for readiness reporting. */
  async ping(): Promise<boolean> {
    const key = this.key('ping');
    const token = randomBytes(4).toString('hex');
    await this.guard(() => this.cache.set(key, token, 5000), undefined);
    const read = await this.guard(() => this.cache.get<string>(key), undefined);
    return read === token;
  }

  /** skippable: a read or fill, skipped during the cool-down after a failure. */
  private async guard<T>(
    op: () => Promise<T>,
    fallback: T,
    skippable = false,
  ): Promise<T> {
    if (skippable && Date.now() < this.skipUntil) return fallback;
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        op(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new Error(`cache timed out after ${this.timeoutMs}ms`)),
            this.timeoutMs,
          );
        }),
      ]);
      this.lastOk = Date.now();
      return result;
    } catch (error) {
      this.recordError(error);
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }

  private recordError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.lastError = { message, at: new Date() };
    this.skipUntil = Date.now() + CACHE_COOL_DOWN_MS;
    // At most one log line every 30 s: a down Redis must not flood the logs.
    if (Date.now() - this.lastLogged > 30_000) {
      this.lastLogged = Date.now();
      this.logger.warn(`cache unavailable, continuing without it: ${message}`);
    }
  }
}
