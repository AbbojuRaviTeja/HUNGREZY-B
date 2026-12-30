import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppCache } from '../cache/app-cache.service.js';
import { CATALOG_SCOPE } from '../cache/cache-keys.js';
import type { Env } from '../config/env.js';
import { popularRestaurants } from '../generated/prisma/sql.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * C in the Bayesian average (see prisma/sql/popularRestaurants.sql): each
 * restaurant starts with 20 "virtual" ratings at the global mean. Roughly the
 * median review count of an established Yelp restaurant; tune it once Phase 3
 * EDA gives the real distribution.
 */
export const BAYESIAN_PRIOR_WEIGHT = 20;

export interface PopularityFilter {
  /** Cuisine names; empty = any cuisine. */
  cuisines: string[];
  near?: { lat: number; lng: number; radiusMeters: number };
  excludeIds: string[];
  limit: number;
}

export interface PopularRow {
  id: string;
  score: number;
}

/** Popularity pools are cached in blocks of this many rows. */
const POOL_STEP = 50;
const POOL_MAX = 500;

/**
 * Bayesian-average popularity, the cold-start and fallback ranking.
 *
 * Cached (POPULARITY_CACHE_TTL_SECONDS): the ranking for a (cuisines, place)
 * is the same for everyone, so one pool of the top N is cached and each
 * caller's exclusions are removed in memory. The key embeds the catalog
 * generation, which restaurant writes bump, so a closed or deactivated place
 * leaves the cached pools at once. When exclusions eat into a full pool, the
 * database is asked directly instead of serving a short list.
 */
@Injectable()
export class PopularityService {
  private readonly ttlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: AppCache,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs =
      config.get('POPULARITY_CACHE_TTL_SECONDS', { infer: true }) * 1000;
  }

  async top(filter: PopularityFilter): Promise<PopularRow[]> {
    const needed = filter.limit + filter.excludeIds.length;
    const poolSize = Math.ceil(needed / POOL_STEP) * POOL_STEP;
    if (this.ttlMs === 0 || poolSize > POOL_MAX) return this.query(filter);

    const generation = await this.cache.generation(CATALOG_SCOPE);
    const key = this.cache.key(
      'pop',
      generation,
      createHash('sha256')
        .update(
          JSON.stringify([
            [...filter.cuisines].sort(),
            filter.near ?? null,
            poolSize,
          ]),
        )
        .digest('hex')
        .slice(0, 32),
    );
    const pool = await this.cache.wrap(
      key,
      () => this.query({ ...filter, excludeIds: [], limit: poolSize }),
      this.ttlMs,
    );
    const excluded = new Set(filter.excludeIds);
    const rows = pool.filter((row) => !excluded.has(row.id));
    if (rows.length < filter.limit && pool.length === poolSize) {
      return this.query(filter); // the pool was cut short by the exclusions
    }
    return rows.slice(0, filter.limit);
  }

  private async query(filter: PopularityFilter): Promise<PopularRow[]> {
    const rows = await this.prisma.$queryRawTyped(
      popularRestaurants(
        BAYESIAN_PRIOR_WEIGHT,
        filter.cuisines,
        filter.near?.lat ?? null,
        filter.near?.lng ?? null,
        filter.near?.radiusMeters ?? null,
        filter.excludeIds,
        filter.limit,
      ),
    );
    return rows.map((row) => ({ id: row.id, score: row.score ?? 0 }));
  }
}
