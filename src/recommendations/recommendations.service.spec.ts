import type { InteractionsService } from '../interactions/interactions.service.js';
import type { PreferencesService } from '../preferences/preferences.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { MlClient, MlUnavailableError } from './ml.client.js';
import type { PopularityService } from './popularity.service.js';
import { RecommendationsService } from './recommendations.service.js';

// A tiny catalog around Philadelphia City Hall (39.9526, -75.1652).
const base = {
  address: null,
  city: 'Philadelphia',
  state: 'PA',
  postalCode: null,
  priceLevel: 2,
  attributes: null,
  hours: null,
  yelpStars: 4,
  yelpReviewCount: 100,
  ratingSum: 0,
  ratingCount: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const catalog = [
  {
    ...base,
    id: 'near-thai',
    yelpBusinessId: 'y-near-thai',
    name: 'Near Thai',
    latitude: 39.953,
    longitude: -75.165,
    categories: ['Thai'],
    isOpen: true,
  },
  {
    ...base,
    id: 'closed',
    yelpBusinessId: 'y-closed',
    name: 'Closed',
    latitude: 39.953,
    longitude: -75.165,
    categories: ['Thai'],
    isOpen: false,
  },
  {
    ...base,
    id: 'far',
    yelpBusinessId: 'y-far',
    name: 'Far (Pittsburgh)',
    latitude: 40.44,
    longitude: -79.99,
    categories: ['Thai'],
    isOpen: true,
  },
  {
    ...base,
    id: 'dismissed',
    yelpBusinessId: 'y-dismissed',
    name: 'Dismissed',
    latitude: 39.953,
    longitude: -75.165,
    categories: ['Thai'],
    isOpen: true,
  },
  {
    ...base,
    id: 'popular',
    yelpBusinessId: 'y-popular',
    name: 'Popular',
    latitude: 39.954,
    longitude: -75.166,
    categories: ['Pizza'],
    isOpen: true,
  },
];

type Where = {
  id?: { in: string[] };
  yelpBusinessId?: { in?: string[]; not?: null };
};

// Supports the two filter shapes the service uses: { in: [...] } and { not: null }.
function matchesYelpId(
  filter: Where['yelpBusinessId'],
  value: string | null,
): boolean {
  if (!filter) return true;
  if (filter.in && !filter.in.includes(value as string)) return false;
  if ('not' in filter && filter.not === null && value === null) return false;
  return true;
}

function setup(ml: Partial<MlClient>) {
  const prisma = {
    restaurant: {
      findMany: vi.fn(async ({ where }: { where: Where }) =>
        catalog.filter(
          (r) =>
            (!where.id || where.id.in.includes(r.id)) &&
            matchesYelpId(where.yelpBusinessId, r.yelpBusinessId),
        ),
      ),
      findUnique: vi.fn(),
    },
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
  const service = new RecommendationsService(
    prisma as unknown as PrismaService,
    ml as MlClient,
    popularity as unknown as PopularityService,
    preferences as unknown as PreferencesService,
    interactions as unknown as InteractionsService,
  );
  return { service, popularity };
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
      })),
    });
    const { service, popularity } = setup({ recommend });

    const result = await service.feed('user-1', { k: 2 });

    expect(
      result.items.map((item) => [item.restaurant.id, item.source]),
    ).toEqual([
      ['near-thai', 'ml'],
      ['popular', 'popularity'],
    ]);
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
    expect(result.items[0].source).toBe('popularity');
    expect(result.modelVersion).toBeNull();
    // Cold start / fallback uses the onboarding cuisines and home location.
    expect(popularity.top.mock.calls[0][0]).toMatchObject({
      categories: ['Thai'],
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
