import { Injectable } from '@nestjs/common';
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

@Injectable()
export class PopularityService {
  constructor(private readonly prisma: PrismaService) {}

  async top(filter: PopularityFilter): Promise<PopularRow[]> {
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
