import { ConfigService } from '@nestjs/config';
import { AppCache } from '../cache/app-cache.service.js';
import { ALL_RECS_SCOPE, userRecScope } from '../cache/cache-keys.js';
import type { Env } from '../config/env.js';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { type Page, decodeCursor, toPage } from '../common/pagination.js';
import type {
  CandidateSource,
  FeedbackType,
  RecommendationKind,
} from '../generated/prisma/client.js';
import {
  INTERACTION_WEIGHTS,
  InteractionsService,
} from '../interactions/interactions.service.js';
import { PreferencesService } from '../preferences/preferences.service.js';
import {
  type RestaurantSummary,
  type SummaryRow,
  toSummary,
} from '../restaurants/restaurant.view.js';
import { RestaurantsRepository } from '../restaurants/restaurants.repository.js';
import { haversineMeters } from './geo.js';
import { MlClient, MlUnavailableError } from './ml.client.js';
import type {
  MlContext,
  MlRecommendRequest,
  MlRecommendResponse,
} from './ml.contract.js';
import { PopularityService } from './popularity.service.js';
import { RecommendationLogRepository } from './recommendation-log.repository.js';
import {
  type FeedQuery,
  type FeedbackInput,
  type HistoryQuery,
  historyCursorSchema,
} from './recommendations.schemas.js';

export interface RecommendedItem {
  position: number;
  restaurant: RestaurantSummary;
  score: number;
  /** Candidate generator that produced the item (POPULARITY_FALLBACK = backend fallback). */
  source: CandidateSource;
  reason?: string;
}

export interface RecommendationResult {
  /** Echo this (with each item's position) in interaction events. */
  requestId: string;
  modelVersion: string | null;
  /** True when some or all items came from the popularity fallback. */
  fallback: boolean;
  items: RecommendedItem[];
}

export interface HistoryEntry {
  requestId: string;
  kind: RecommendationKind;
  createdAt: Date;
  modelVersion: string | null;
  fallback: boolean;
  seedRestaurantId: string | null;
  items: {
    position: number;
    score: number;
    source: CandidateSource;
    exposed: boolean;
    feedback: FeedbackType | null;
    restaurant: RestaurantSummary;
  }[];
}

interface Candidate {
  id: string;
  score: number;
  source: CandidateSource;
  reason?: string;
}

type Near = { lat: number; lng: number; radiusMeters: number };

// Ask the model for more than we need: some results get filtered out here
// (closed, deactivated, too far, wrong cuisine, already reviewed or dismissed).
const OVERFETCH = 3;
const SIMILAR_CACHE_MS = 10 * 60 * 1000;

const ML_SOURCES: Record<string, CandidateSource> = {
  content: 'CONTENT',
  collaborative: 'COLLABORATIVE',
  matrix_factorization: 'MATRIX_FACTORIZATION',
  popularity: 'POPULARITY',
  geographic: 'GEOGRAPHIC',
  similarity: 'SIMILARITY',
};

export function toCandidateSource(source: string | undefined): CandidateSource {
  return (source && ML_SOURCES[source]) || 'UNKNOWN';
}

/**
 * Where and when the user is asking, for the model. Undefined when there is
 * nothing to send, which the ML service treats as "no context".
 */
function mlContext(
  near: Near | undefined,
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
 * Orchestration only: the ML service ranks, this service applies the business
 * rules that depend on live data the model doesn't see (opening status,
 * deactivation, location, what the user just did), tops up from popularity
 * when needed and logs exactly what was served. No ranking algorithm lives here.
 */
@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);
  private readonly recTtlMs: number;

  constructor(
    private readonly restaurants: RestaurantsRepository,
    private readonly ml: MlClient,
    private readonly popularity: PopularityService,
    private readonly preferences: PreferencesService,
    private readonly interactions: InteractionsService,
    private readonly log: RecommendationLogRepository,
    private readonly cache: AppCache,
    config: ConfigService<Env, true>,
  ) {
    this.recTtlMs = config.get('REC_CACHE_TTL_SECONDS', { infer: true }) * 1000;
  }

  /**
   * The user's ML ranking, cached. The key is a hash of exactly the request
   * sent to the model (preferences, recent interactions, exclusions, place,
   * hour, k), so any change to those inputs is a different key: a cached
   * ranking is never stale with respect to what the user did or changed.
   * On top of that the key embeds two generations: the user's (bumped on
   * preference changes and feedback, explicit invalidation) and a global one
   * (bumped when the ML service reports a new model version, or by an admin).
   * Only successful ML answers are cached, never the popularity fallback, and
   * business filters are re-applied to fresh rows on every request.
   */
  private async rankFromMl(
    userId: string,
    request: MlRecommendRequest,
  ): Promise<MlRecommendResponse | null> {
    const key =
      this.recTtlMs > 0
        ? this.cache.key(
            'rec',
            await this.cache.generation(ALL_RECS_SCOPE),
            await this.cache.generation(userRecScope(userId)),
            createHash('sha256')
              .update(JSON.stringify(request))
              .digest('hex')
              .slice(0, 40),
          )
        : null;
    if (key) {
      const cached = await this.cache.get<MlRecommendResponse>(key);
      if (cached) return cached;
    }
    try {
      const response = await this.ml.recommend(request);
      await this.noteModelVersion(response.model_version);
      if (key) await this.cache.set(key, response, this.recTtlMs);
      return response;
    } catch (error) {
      if (!(error instanceof MlUnavailableError)) throw error;
      this.logger.warn(`${error.message}; serving popularity fallback`);
      return null;
    }
  }

  /** A new model makes every cached ranking obsolete: bump the global generation. */
  private async noteModelVersion(version: string): Promise<void> {
    const key = this.cache.key('ml', 'model-version');
    const seen = await this.cache.get<string>(key);
    if (seen === version) return;
    await this.cache.set(key, version, 7 * 24 * 3600 * 1000);
    if (seen !== undefined) {
      this.logger.log(`ML model changed ${seen} -> ${version}`);
      await this.cache.bump(ALL_RECS_SCOPE);
    }
  }

  /** Explicit invalidation of one user's cached rankings. */
  invalidateUser(userId: string): Promise<void> {
    return this.cache.bump(userRecScope(userId));
  }

  /** Admin: drop every cached ranking (e.g. right after a model rollback). */
  invalidateAll(): Promise<void> {
    return this.cache.bump(ALL_RECS_SCOPE);
  }

  async feed(userId: string, query: FeedQuery): Promise<RecommendationResult> {
    const started = performance.now();
    const [prefs, recent, excludedIds] = await Promise.all([
      this.preferences.get(userId),
      this.interactions.recent(userId),
      this.interactions.excludedRestaurantIds(userId),
    ]);
    const near = this.resolveLocation(query, prefs);
    const cuisines = query.category ? [query.category] : prefs.cuisines;

    const mlResponse = await this.rankFromMl(userId, {
      user_id: userId,
      k: query.k * OVERFETCH,
      profile: {
        cuisines,
        price_levels: prefs.priceLevels,
        dietary: prefs.dietary,
        interactions: recent
          .filter((event) => event.restaurant.yelpBusinessId !== null)
          .map((event) => ({
            business_id: event.restaurant.yelpBusinessId as string,
            type: event.type as
              'VIEW' | 'CLICK' | 'SAVE' | 'UNSAVE' | 'DISMISS' | 'REVIEW',
            weight: INTERACTION_WEIGHTS[event.type],
            timestamp: event.occurredAt.toISOString(),
          })),
      },
      exclude_business_ids: await this.yelpIdsOf(excludedIds),
      context: mlContext(near, query),
    });

    const result = await this.assemble({
      k: query.k,
      mlCandidates: mlResponse ? await this.candidatesFromMl(mlResponse) : [],
      modelVersion: mlResponse?.model_version ?? null,
      excludedIds,
      cuisines: query.category ? [query.category] : [],
      fallbackCuisines: cuisines,
      near,
    });
    await this.log.record({
      id: result.requestId,
      userId,
      kind: 'PERSONALIZED',
      modelVersion: result.modelVersion,
      k: query.k,
      fallback: result.fallback,
      usedLocation: near !== undefined,
      radiusKm: near ? near.radiusMeters / 1000 : undefined,
      hour: query.hour,
      diversity: query.diversity,
      cuisine: query.category,
      latencyMs: Math.round(performance.now() - started),
      items: this.logItems(result),
    });
    return result;
  }

  /** Similar restaurants; userId is set when the caller is signed in. */
  async similar(
    restaurantId: string,
    k: number,
    userId: string | null = null,
  ): Promise<RecommendationResult> {
    const started = performance.now();
    const restaurant = await this.restaurants.findById(restaurantId);
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    let mlResponse: MlRecommendResponse | null = null;
    if (restaurant.yelpBusinessId) {
      mlResponse = await this.similarFromMl(
        restaurant.yelpBusinessId,
        k * OVERFETCH,
      );
    }
    const result = await this.assemble({
      k,
      mlCandidates: mlResponse ? await this.candidatesFromMl(mlResponse) : [],
      modelVersion: mlResponse?.model_version ?? null,
      excludedIds: [restaurant.id],
      cuisines: [],
      // Fallback for "similar": popular places sharing a cuisine, nearby.
      fallbackCuisines: restaurant.cuisines.map((c) => c.cuisine.name),
      near: {
        lat: restaurant.latitude,
        lng: restaurant.longitude,
        radiusMeters: 10_000,
      },
    });
    await this.log.record({
      id: result.requestId,
      userId,
      kind: 'SIMILAR',
      modelVersion: result.modelVersion,
      seedRestaurantId: restaurant.id,
      k,
      fallback: result.fallback,
      usedLocation: false,
      latencyMs: Math.round(performance.now() - started),
      items: this.logItems(result),
    });
    return result;
  }

  /** Feedback on one item of one of the user's own lists. Idempotent. */
  async feedback(userId: string, requestId: string, input: FeedbackInput) {
    const request = await this.log.findOwnedRequest(requestId, userId);
    if (!request) throw new NotFoundException('Recommendation not found');
    if (
      !request.impressions.some((i) => i.restaurantId === input.restaurantId)
    ) {
      throw new BadRequestException(
        'That restaurant was not in this recommendation list',
      );
    }
    const saved = await this.log.saveFeedback({ requestId, userId, ...input });
    await this.invalidateUser(userId); // feedback changes what should rank
    return {
      requestId,
      restaurantId: saved.restaurantId,
      type: saved.type,
      comment: saved.comment,
      updatedAt: saved.updatedAt,
    };
  }

  async history(
    userId: string,
    query: HistoryQuery,
  ): Promise<Page<HistoryEntry>> {
    const cursor = query.cursor
      ? decodeCursor(query.cursor, historyCursorSchema)
      : undefined;
    const rows = await this.log.history(userId, query.limit, cursor);
    const entries = rows.map((row) => {
      const feedback = new Map(
        row.feedback.map((f) => [f.restaurantId, f.type]),
      );
      return {
        requestId: row.id,
        kind: row.kind,
        createdAt: row.createdAt,
        modelVersion: row.modelVersion?.version ?? null,
        fallback: row.fallback,
        seedRestaurantId: row.seedRestaurantId,
        items: row.impressions.map((i) => ({
          position: i.position,
          score: i.score,
          source: i.source,
          exposed: i.exposedAt !== null,
          feedback: feedback.get(i.restaurant.id) ?? null,
          restaurant: toSummary(i.restaurant),
        })),
      };
    });
    return toPage(entries, query.limit, (last) => ({
      t: last.createdAt.toISOString(),
      id: last.requestId,
    }));
  }

  /** ML similar lists depend only on the restaurant and model, so they are cached. */
  private async similarFromMl(
    yelpId: string,
    k: number,
  ): Promise<MlRecommendResponse | null> {
    const key = this.cache.key(
      'ml-similar',
      await this.cache.generation(ALL_RECS_SCOPE),
      yelpId,
      k,
    );
    const cached = await this.cache.get<MlRecommendResponse>(key);
    if (cached) return cached;
    try {
      const response = await this.ml.similar(yelpId, k);
      await this.cache.set(key, response, SIMILAR_CACHE_MS);
      return response;
    } catch (error) {
      if (!(error instanceof MlUnavailableError)) throw error;
      this.logger.warn(`${error.message}; serving popularity fallback`);
      return null;
    }
  }

  private logItems(result: RecommendationResult) {
    return result.items.map((item) => ({
      restaurantId: item.restaurant.id,
      position: item.position,
      score: item.score,
      source: item.source,
    }));
  }

  private resolveLocation(
    query: FeedQuery,
    prefs: {
      homeLatitude: number | null;
      homeLongitude: number | null;
      maxDistanceKm: number;
    },
  ): Near | undefined {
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
    const rows = await this.restaurants.findManyOrdered(restaurantIds);
    return rows.flatMap((row) => row.yelpBusinessId ?? []);
  }

  /** Maps Yelp ids back to our ids, keeping the model's order. Unknown ids are dropped. */
  private async candidatesFromMl(
    response: MlRecommendResponse,
  ): Promise<Candidate[]> {
    const ids = await this.restaurants.idsByYelpId(
      response.items.map((i) => i.business_id),
    );
    return response.items.flatMap((item) => {
      const id = ids.get(item.business_id);
      return id
        ? [
            {
              id,
              score: item.score,
              source: toCandidateSource(item.source),
              reason: item.reason,
            },
          ]
        : [];
    });
  }

  private passes(
    row: SummaryRow,
    input: { excluded: Set<string>; cuisines: string[]; near?: Near },
  ): boolean {
    if (input.excluded.has(row.id) || !row.isOpen) return false;
    if (
      input.cuisines.length > 0 &&
      !row.cuisines.some((c) => input.cuisines.includes(c.cuisine.name))
    ) {
      return false;
    }
    return (
      !input.near ||
      haversineMeters(
        input.near.lat,
        input.near.lng,
        row.latitude,
        row.longitude,
      ) <= input.near.radiusMeters
    );
  }

  private async assemble(input: {
    k: number;
    mlCandidates: Candidate[];
    modelVersion: string | null;
    excludedIds: string[];
    cuisines: string[];
    fallbackCuisines: string[];
    near?: Near;
  }): Promise<RecommendationResult> {
    const excluded = new Set(input.excludedIds);
    // findManyOrdered also drops deactivated restaurants.
    const rows = await this.restaurants.findManyOrdered(
      input.mlCandidates.map((c) => c.id),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items: Omit<RecommendedItem, 'position'>[] = [];
    for (const candidate of input.mlCandidates) {
      if (items.length >= input.k) break;
      const row = byId.get(candidate.id);
      if (
        !row ||
        !this.passes(row, {
          excluded,
          cuisines: input.cuisines,
          near: input.near,
        })
      )
        continue;
      items.push({
        restaurant: toSummary(row),
        score: candidate.score,
        source: candidate.source,
        reason: candidate.reason,
      });
    }

    // Popularity top-up. An explicit filter (cuisines) is a hard rule, also
    // for the top-up. Preferences are soft: first within the preferred
    // cuisines, then (if a niche cuisine left the list short) across all.
    const passes =
      input.cuisines.length > 0
        ? [input.cuisines]
        : input.fallbackCuisines.length > 0
          ? [input.fallbackCuisines, []]
          : [[]];
    for (const cuisines of passes) {
      const missing = input.k - items.length;
      if (missing <= 0) break;
      const top = await this.popularity.top({
        cuisines,
        near: input.near,
        excludeIds: [...excluded, ...items.map((item) => item.restaurant.id)],
        limit: missing,
      });
      const fallbackRows = await this.restaurants.findManyOrdered(
        top.map((row) => row.id),
      );
      const score = new Map(top.map((row) => [row.id, row.score]));
      for (const row of fallbackRows) {
        items.push({
          restaurant: toSummary(row),
          score: score.get(row.id) ?? 0,
          source: 'POPULARITY_FALLBACK',
        });
      }
    }

    return {
      requestId: randomUUID(),
      modelVersion: input.modelVersion,
      fallback: items.some((item) => item.source === 'POPULARITY_FALLBACK'),
      items: items.map((item, i) => ({ position: i + 1, ...item })),
    };
  }
}
