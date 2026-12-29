import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  INTERACTION_WEIGHTS,
  InteractionsService,
} from '../interactions/interactions.service.js';
import { PreferencesService } from '../preferences/preferences.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type RestaurantSummary,
  toSummary,
} from '../restaurants/restaurants.service.js';
import { haversineMeters } from './geo.js';
import { MlClient, MlUnavailableError } from './ml.client.js';
import type { MlContext, MlRecommendResponse } from './ml.contract.js';
import { PopularityService } from './popularity.service.js';
import type { FeedQuery } from './recommendations.schemas.js';

export interface RecommendedItem {
  restaurant: RestaurantSummary;
  score: number;
  source: 'ml' | 'popularity';
  reason?: string;
}

export interface RecommendationResult {
  /** Echo this in interaction context so clicks can be tied to this list. */
  requestId: string;
  modelVersion: string | null;
  /** True when some or all items came from the popularity fallback. */
  fallback: boolean;
  items: RecommendedItem[];
}

interface Candidate {
  id: string;
  score: number;
  reason?: string;
}

// Ask the model for more than we need: some results get filtered out here
// (closed, too far, wrong cuisine, already reviewed or dismissed).
const OVERFETCH = 3;

/**
 * Where and when the user is asking, for the model: location and radius pull
 * nearby places up (and the radius keeps far ones out), the local hour favours
 * places busy at that time, and diversity varies the list. Undefined when
 * there is nothing to send, which the ML service treats as "no context".
 */
function mlContext(
  near: { lat: number; lng: number; radiusMeters: number } | undefined,
  query: FeedQuery,
): MlContext | undefined {
  const context: MlContext = {
    ...(near && {
      latitude: near.lat,
      longitude: near.lng,
      radius_km: near.radiusMeters / 1000,
    }),
    ...(query.hour !== undefined && { hour: query.hour }),
    ...(query.diversity !== undefined && { diversity: query.diversity }),
  };
  return Object.keys(context).length > 0 ? context : undefined;
}

/**
 * The pipeline: ML candidates -> business filters -> top-up from popularity.
 * The ML service ranks; this service owns the rules that depend on live data
 * the model doesn't see (opening status, location, what the user just did).
 */
@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ml: MlClient,
    private readonly popularity: PopularityService,
    private readonly preferences: PreferencesService,
    private readonly interactions: InteractionsService,
  ) {}

  async feed(userId: string, query: FeedQuery): Promise<RecommendationResult> {
    const [prefs, recent, excludedIds] = await Promise.all([
      this.preferences.get(userId),
      this.interactions.recent(userId),
      this.interactions.excludedRestaurantIds(userId),
    ]);

    const near = this.resolveLocation(query, prefs);
    const categories = query.category ? [query.category] : prefs.cuisines;

    let mlResponse: MlRecommendResponse | null = null;
    try {
      const excludedYelpIds = await this.yelpIdsOf(excludedIds);
      mlResponse = await this.ml.recommend({
        user_id: userId,
        k: query.k * OVERFETCH,
        profile: {
          cuisines: query.category ? [query.category] : prefs.cuisines,
          price_levels: prefs.priceLevels,
          dietary: prefs.dietary,
          interactions: recent
            .filter((event) => event.restaurant.yelpBusinessId !== null)
            .map((event) => ({
              business_id: event.restaurant.yelpBusinessId as string,
              type: event.type as Exclude<typeof event.type, 'IMPRESSION'>,
              weight: INTERACTION_WEIGHTS[event.type],
              timestamp: event.createdAt.toISOString(),
            })),
        },
        exclude_business_ids: excludedYelpIds,
        context: mlContext(near, query),
      });
    } catch (error) {
      if (!(error instanceof MlUnavailableError)) throw error;
      this.logger.warn(`${error.message}; serving popularity fallback`);
    }

    const mlCandidates = mlResponse
      ? await this.candidatesFromMl(mlResponse)
      : [];
    return this.assemble({
      k: query.k,
      mlCandidates,
      modelVersion: mlResponse?.model_version ?? null,
      excludedIds,
      categories: query.category ? [query.category] : [],
      fallbackCategories: categories,
      near,
    });
  }

  async similar(
    restaurantId: string,
    k: number,
  ): Promise<RecommendationResult> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        id: true,
        yelpBusinessId: true,
        categories: true,
        latitude: true,
        longitude: true,
      },
    });
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    let mlResponse: MlRecommendResponse | null = null;
    if (restaurant.yelpBusinessId) {
      try {
        mlResponse = await this.ml.similar(
          restaurant.yelpBusinessId,
          k * OVERFETCH,
        );
      } catch (error) {
        if (!(error instanceof MlUnavailableError)) throw error;
        this.logger.warn(`${error.message}; serving popularity fallback`);
      }
    }

    const mlCandidates = mlResponse
      ? await this.candidatesFromMl(mlResponse)
      : [];
    return this.assemble({
      k,
      mlCandidates,
      modelVersion: mlResponse?.model_version ?? null,
      excludedIds: [restaurant.id],
      categories: [],
      // Fallback for "similar": popular places sharing a category, nearby.
      fallbackCategories: restaurant.categories,
      near: {
        lat: restaurant.latitude,
        lng: restaurant.longitude,
        radiusMeters: 10_000,
      },
    });
  }

  private resolveLocation(
    query: FeedQuery,
    prefs: {
      homeLatitude: number | null;
      homeLongitude: number | null;
      maxDistanceKm: number;
    },
  ): { lat: number; lng: number; radiusMeters: number } | undefined {
    const radiusMeters = (query.radiusKm ?? prefs.maxDistanceKm) * 1000;
    if (query.lat !== undefined && query.lng !== undefined) {
      return { lat: query.lat, lng: query.lng, radiusMeters };
    }
    if (prefs.homeLatitude !== null && prefs.homeLongitude !== null) {
      return {
        lat: prefs.homeLatitude,
        lng: prefs.homeLongitude,
        radiusMeters,
      };
    }
    return undefined;
  }

  private async yelpIdsOf(restaurantIds: string[]): Promise<string[]> {
    if (restaurantIds.length === 0) return [];
    const rows = await this.prisma.restaurant.findMany({
      where: { id: { in: restaurantIds }, yelpBusinessId: { not: null } },
      select: { yelpBusinessId: true },
    });
    return rows.map((row) => row.yelpBusinessId as string);
  }

  /** Maps Yelp ids back to our ids, keeping the model's order. Unknown ids are dropped. */
  private async candidatesFromMl(
    response: MlRecommendResponse,
  ): Promise<Candidate[]> {
    const yelpIds = response.items.map((item) => item.business_id);
    const rows = await this.prisma.restaurant.findMany({
      where: { yelpBusinessId: { in: yelpIds } },
      select: { id: true, yelpBusinessId: true },
    });
    const idByYelp = new Map(rows.map((row) => [row.yelpBusinessId, row.id]));
    return response.items.flatMap((item) => {
      const id = idByYelp.get(item.business_id);
      return id ? [{ id, score: item.score, reason: item.reason }] : [];
    });
  }

  private async assemble(input: {
    k: number;
    mlCandidates: Candidate[];
    modelVersion: string | null;
    excludedIds: string[];
    categories: string[];
    fallbackCategories: string[];
    near?: { lat: number; lng: number; radiusMeters: number };
  }): Promise<RecommendationResult> {
    const excluded = new Set(input.excludedIds);
    const rows = await this.prisma.restaurant.findMany({
      where: {
        id: { in: input.mlCandidates.map((candidate) => candidate.id) },
      },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));

    const items: RecommendedItem[] = [];
    for (const candidate of input.mlCandidates) {
      if (items.length >= input.k) break;
      const row = byId.get(candidate.id);
      if (!row || excluded.has(row.id) || !row.isOpen) continue;
      if (
        input.categories.length > 0 &&
        !input.categories.some((c) => row.categories.includes(c))
      ) {
        continue;
      }
      if (
        input.near &&
        haversineMeters(
          input.near.lat,
          input.near.lng,
          row.latitude,
          row.longitude,
        ) > input.near.radiusMeters
      ) {
        continue;
      }
      items.push({
        restaurant: toSummary(row),
        score: candidate.score,
        source: 'ml',
        reason: candidate.reason,
      });
    }

    // Popularity top-up: first within the preferred categories, then (if a
    // niche cuisine left the list short) across all categories.
    const passes =
      input.fallbackCategories.length > 0
        ? [input.fallbackCategories, []]
        : [[]];
    for (const categories of passes) {
      const missing = input.k - items.length;
      if (missing <= 0) break;
      const top = await this.popularity.top({
        categories,
        near: input.near,
        excludeIds: [...excluded, ...items.map((item) => item.restaurant.id)],
        limit: missing,
      });
      const fallbackRows = await this.prisma.restaurant.findMany({
        where: { id: { in: top.map((row) => row.id) } },
      });
      const fallbackById = new Map(fallbackRows.map((row) => [row.id, row]));
      for (const { id, score } of top) {
        const row = fallbackById.get(id);
        if (row)
          items.push({
            restaurant: toSummary(row),
            score,
            source: 'popularity',
          });
      }
    }

    return {
      requestId: randomUUID(),
      modelVersion: input.modelVersion,
      fallback: items.some((item) => item.source === 'popularity'),
      items,
    };
  }
}
