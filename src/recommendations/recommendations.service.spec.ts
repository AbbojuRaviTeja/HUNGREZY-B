import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { memoryAppCache } from '../cache/testing.js';
import type { Env } from '../config/env.js';
import type { InteractionsService } from '../interactions/interactions.service.js';
import type { PreferencesService } from '../preferences/preferences.service.js';
import type { SummaryRow } from '../restaurants/restaurant.view.js';
import type { RestaurantsRepository } from '../restaurants/restaurants.repository.js';
import { MlClient, MlUnavailableError } from './ml.client.js';
import type { PopularityService } from './popularity.service.js';
import type { RecommendationLogRepository } from './recommendation-log.repository.js';
import {
  RecommendationsService,
  toCandidateSource,
} from './recommendations.service.js';

// A tiny catalog around Philadelphia City Hall (39.9526, -75.1652).
const base = {
  address: null,
  city: 'Philadelphia',
  state: 'PA',
  postalCode: null,
  location: null,
  priceLevel: 2,
  attributes: null,
  hours: null,
  yelpStars: 4,
  yelpReviewCount: 100,
  ratingSum: 0,
  ratingCount: 0,
  ratingAvg: 4,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  categories: [{ category: { name: 'Restaurants' } }],
};
const thai = [{ cuisine: { name: 'Thai' } }];
const catalog: SummaryRow[] = [
  {
    ...base,
    id: 'near-thai',
    yelpBusinessId: 'y-near-thai',
    name: 'Near Thai',
    latitude: 39.953,
    longitude: -75.165,
    cuisines: thai,
    isOpen: true,
  },
  {
    ...base,
    id: 'closed',
    yelpBusinessId: 'y-closed',
    name: 'Closed',
    latitude: 39.953,
    longitude: -75.165,
    cuisines: thai,
    isOpen: false,
  },
  {
    ...base,
    id: 'far',
    yelpBusinessId: 'y-far',
    name: 'Far (Pittsburgh)',
    latitude: 40.44,
    longitude: -79.99,
    cuisines: thai,
    isOpen: true,
  },
  {
    ...base,
    id: 'dismissed',
    yelpBusinessId: 'y-dismissed',
    name: 'Dismissed',
    latitude: 39.953,
    longitude: -75.165,
    cuisines: thai,
    isOpen: true,
  },
  {
    ...base,
    id: 'popular',
    yelpBusinessId: 'y-popular',
    name: 'Popular',
    latitude: 39.954,
    longitude: -75.166,
    cuisines: [{ cuisine: { name: 'Pizza' } }],
    isOpen: true,
  },
];

function setup(ml: Partial<MlClient>) {
  const restaurants = {
    findManyOrdered: vi.fn(async (ids: string[]) =>
      ids.flatMap((id) => catalog.find((r) => r.id === id) ?? []),
    ),
    idsByYelpId: vi.fn(
      async (yelpIds: string[]) =>
        new Map(
          catalog
            .filter((r) => yelpIds.includes(r.yelpBusinessId as string))
            .map((r) => [r.yelpBusinessId as string, r.id]),
        ),
    ),
    findById: vi.fn(
      async (id: string) => catalog.find((r) => r.id === id) ?? null,
    ),
  };
  const popularity = {
    top: vi.fn().mockResolvedValue([{ id: 'popular', score: 4.1 }]),
  };
  const preferences = {
    get: vi.fn().mockResolvedValue({
      cuisines: ['Thai'],
      priceLevels: [],
      dietary: [],
      homeLatitude: 39.9526,
      homeLongitude: -75.1652,
      maxDistanceKm: 5,
      onboarded: true,
    }),
  };
  const interactions = {
    recent: vi.fn().mockResolvedValue([]),
    excludedRestaurantIds: vi.fn().mockResolvedValue(['dismissed']),
  };
  const log = {
    record: vi.fn(),
    findOwnedRequest: vi.fn(),
    saveFeedback: vi.fn(),
    history: vi.fn(),
  };
  const cache = memoryAppCache();
  const config = {
    get: (key: string) => ({ REC_CACHE_TTL_SECONDS: 120 })[key],
  } as unknown as ConfigService<Env, true>;
  const service = new RecommendationsService(
    restaurants as unknown as RestaurantsRepository,
    ml as MlClient,
    popularity as unknown as PopularityService,
    preferences as unknown as PreferencesService,
    interactions as unknown as InteractionsService,
    log as unknown as RecommendationLogRepository,
    cache,
    config,
  );
  return { service, popularity, log, cache };
}

describe('RecommendationsService.feed', () => {
  it('filters ML results (closed, too far, dismissed) and tops up from popularity', async () => {
    const recommend = vi.fn().mockResolvedValue({
      model_version: 'hybrid-v1',
      items: [
        'y-far',
        'y-closed',
        'y-dismissed',
        'y-near-thai',
        'y-unknown',
      ].map((business_id, i) => ({
        business_id,
        score: 1 - i * 0.1,
        source: 'matrix_factorization',
      })),
    });
    const { service, popularity, log } = setup({ recommend });

    const result = await service.feed('user-1', { k: 2 });

    expect(
      result.items.map((item) => [
        item.position,
        item.restaurant.id,
        item.source,
      ]),
    ).toEqual([
      [1, 'near-thai', 'MATRIX_FACTORIZATION'],
      [2, 'popular', 'POPULARITY_FALLBACK'],
    ]);
    // Exactly what was served is logged under the returned requestId.
    const logged = log.record.mock.calls[0][0];
    expect(logged).toMatchObject({
      id: result.requestId,
      userId: 'user-1',
      kind: 'PERSONALIZED',
      modelVersion: 'hybrid-v1',
      fallback: true,
      usedLocation: true,
      radiusKm: 5,
    });
    expect(logged.items).toEqual([
      {
        restaurantId: 'near-thai',
        position: 1,
        score: 1 - 3 * 0.1,
        source: 'MATRIX_FACTORIZATION',
      },
      {
        restaurantId: 'popular',
        position: 2,
        score: 4.1,
        source: 'POPULARITY_FALLBACK',
      },
    ]);
    expect(logged).not.toHaveProperty('latitude');
    expect(result.modelVersion).toBe('hybrid-v1');
    expect(result.fallback).toBe(true);
    // Dismissed restaurants are excluded on both sides of the call.
    expect(recommend.mock.calls[0][0].exclude_business_ids).toEqual([
      'y-dismissed',
    ]);
    expect(popularity.top.mock.calls[0][0].excludeIds).toEqual(
      expect.arrayContaining(['dismissed', 'near-thai']),
    );
  });

  it('sends location, radius, local hour and diversity as context', async () => {
    const recommend = vi
      .fn()
      .mockResolvedValue({ model_version: 'hybrid-v1', items: [] });
    const { service } = setup({ recommend });

    await service.feed('user-1', { k: 1, hour: 20, diversity: 0.4 });
    // No location in the query: the home location and preferred radius are used.
    expect(recommend.mock.calls[0][0].context).toEqual({
      latitude: 39.9526,
      longitude: -75.1652,
      radius_km: 5,
      hour: 20,
      diversity: 0.4,
    });

    await service.feed('user-1', { k: 1, lat: 40.0, lng: -75.0, radiusKm: 2 });
    expect(recommend.mock.calls[1][0].context).toEqual({
      latitude: 40.0,
      longitude: -75.0,
      radius_km: 2,
    });
  });

  it('serves popularity when the ML service is down', async () => {
    const recommend = vi
      .fn()
      .mockRejectedValue(new MlUnavailableError('timed out after 800ms'));
    const { service, popularity } = setup({ recommend });

    const result = await service.feed('user-1', { k: 1 });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].source).toBe('POPULARITY_FALLBACK');
    expect(result.modelVersion).toBeNull();
    // Cold start / fallback uses the onboarding cuisines and home location.
    expect(popularity.top.mock.calls[0][0]).toMatchObject({
      cuisines: ['Thai'],
      near: { lat: 39.9526, lng: -75.1652, radiusMeters: 5000 },
    });
  });

  it('does not hide programming errors behind the fallback', async () => {
    const recommend = vi.fn().mockRejectedValue(new TypeError('bug'));
    const { service } = setup({ recommend });
    await expect(service.feed('user-1', { k: 1 })).rejects.toBeInstanceOf(
      TypeError,
    );
  });
});

describe('candidate sources', () => {
  it('maps the ML vocabulary and never fails on an unknown or missing source', () => {
    expect(toCandidateSource('collaborative')).toBe('COLLABORATIVE');
    expect(toCandidateSource('similarity')).toBe('SIMILARITY');
    expect(toCandidateSource('something-new')).toBe('UNKNOWN');
    expect(toCandidateSource(undefined)).toBe('UNKNOWN');
  });
});

describe('RecommendationsService.similar', () => {
  it('caches the ML similar list and attributes the log to a signed-in caller', async () => {
    const similar = vi.fn().mockResolvedValue({
      model_version: 'hybrid-v1',
      items: [{ business_id: 'y-near-thai', score: 0.9, source: 'similarity' }],
    });
    const { service, log } = setup({ similar });
    await service.similar('popular', 1, 'user-9');
    await service.similar('popular', 1);
    expect(similar).toHaveBeenCalledTimes(1); // second call served from the cache
    expect(log.record.mock.calls[0][0]).toMatchObject({
      kind: 'SIMILAR',
      userId: 'user-9',
      seedRestaurantId: 'popular',
    });
    expect(log.record.mock.calls[1][0].userId).toBeNull();
  });
});

describe('RecommendationsService.feedback', () => {
  it("only accepts feedback on items of the user's own lists", async () => {
    const { service, log } = setup({});
    log.findOwnedRequest.mockResolvedValueOnce(null);
    await expect(
      service.feedback('u1', 'req', {
        restaurantId: 'near-thai',
        type: 'LIKE',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    log.findOwnedRequest.mockResolvedValueOnce({
      id: 'req',
      impressions: [{ restaurantId: 'near-thai' }],
    });
    await expect(
      service.feedback('u1', 'req', { restaurantId: 'popular', type: 'LIKE' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stores feedback for a served item', async () => {
    const { service, log } = setup({});
    log.findOwnedRequest.mockResolvedValue({
      id: 'req',
      impressions: [{ restaurantId: 'near-thai' }],
    });
    log.saveFeedback.mockResolvedValue({
      restaurantId: 'near-thai',
      type: 'NOT_INTERESTED',
      comment: null,
      updatedAt: new Date(),
    });
    const out = await service.feedback('u1', 'req', {
      restaurantId: 'near-thai',
      type: 'NOT_INTERESTED',
    });
    expect(out).toMatchObject({ requestId: 'req', type: 'NOT_INTERESTED' });
    expect(log.saveFeedback).toHaveBeenCalledWith({
      requestId: 'req',
      userId: 'u1',
      restaurantId: 'near-thai',
      type: 'NOT_INTERESTED',
    });
  });
});

describe('RecommendationsService user ranking cache', () => {
  const ranking = {
    model_version: 'hybrid-v1',
    items: [{ business_id: 'y-near-thai', score: 0.9, source: 'content' }],
  };

  it('reuses the ML ranking while the inputs are unchanged', async () => {
    const recommend = vi.fn().mockResolvedValue(ranking);
    const { service } = setup({ recommend });
    await service.feed('user-1', { k: 1 });
    await service.feed('user-1', { k: 1 });
    expect(recommend).toHaveBeenCalledTimes(1);
    // A different request (another k) is a different key.
    await service.feed('user-1', { k: 2 });
    expect(recommend).toHaveBeenCalledTimes(2);
  });

  it('is invalidated by preference changes, feedback and a new model', async () => {
    const recommend = vi.fn().mockResolvedValue(ranking);
    const { service, cache } = setup({ recommend });
    await service.feed('user-1', { k: 1 });
    await cache.bump('recs:user:user-1'); // what PreferencesService does on save
    await service.feed('user-1', { k: 1 });
    expect(recommend).toHaveBeenCalledTimes(2);

    // The ML service reports a new model: every cached ranking is dropped.
    recommend.mockResolvedValue({ ...ranking, model_version: 'hybrid-v2' });
    await service.invalidateUser('user-1');
    await service.feed('user-1', { k: 1 });
    expect(cache.bump).toHaveBeenLastCalledWith('recs:all');
  });

  it('never caches the popularity fallback', async () => {
    const recommend = vi
      .fn()
      .mockRejectedValueOnce(new MlUnavailableError('down', 'connection'))
      .mockResolvedValue(ranking);
    const { service } = setup({ recommend });
    const first = await service.feed('user-1', { k: 1 });
    expect(first.items[0].source).toBe('POPULARITY_FALLBACK');
    const second = await service.feed('user-1', { k: 1 });
    expect(second.items[0].source).toBe('CONTENT');
    expect(recommend).toHaveBeenCalledTimes(2);
  });

  it('applies live business rules to a cached ranking', async () => {
    const recommend = vi.fn().mockResolvedValue(ranking);
    const { service } = setup({ recommend });
    await service.feed('user-1', { k: 1 });
    // The restaurant closes after the ranking was cached.
    catalog[0].isOpen = false;
    try {
      const result = await service.feed('user-1', { k: 1 });
      expect(result.items.map((i) => i.restaurant.id)).not.toContain(
        'near-thai',
      );
    } finally {
      catalog[0].isOpen = true;
    }
  });
});
