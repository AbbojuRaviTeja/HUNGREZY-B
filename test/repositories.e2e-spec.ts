import { randomBytes, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { InteractionsRepository } from '../src/interactions/interactions.repository.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RecommendationLogRepository } from '../src/recommendations/recommendation-log.repository.js';
import { RestaurantsRepository } from '../src/restaurants/restaurants.repository.js';
import type { ListRestaurantsQuery } from '../src/restaurants/restaurants.schemas.js';

/**
 * Repository integration tests: the repositories and the schema's own rules
 * (constraints, triggers, indexes, cascades) against real PostgreSQL + PostGIS
 * in hungrezy_test, with no HTTP layer in between.
 */
describe('repositories and schema rules (PostgreSQL + PostGIS)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let restaurants: RestaurantsRepository;
  let interactions: InteractionsRepository;
  let log: RecommendationLogRepository;

  let userId: string;
  const ids: Record<string, string> = {};

  // Constraint and error names come through in Prisma's error message.
  const rejectsWith = async (op: Promise<unknown>, pattern: RegExp) => {
    await expect(op).rejects.toThrow(pattern);
  };

  const query = (q: Partial<ListRestaurantsQuery>) =>
    ({ limit: 20, radiusKm: 10, ...q }) as ListRestaurantsQuery & {
      lat: number;
      lng: number;
    };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    restaurants = moduleRef.get(RestaurantsRepository);
    interactions = moduleRef.get(InteractionsRepository);
    log = moduleRef.get(RecommendationLogRepository);
    await prisma.$executeRawUnsafe(
      'TRUNCATE "User", "Restaurant", "Category", "Cuisine", "ModelVersion" CASCADE',
    );

    const user = await prisma.user.create({
      data: {
        email: 'repo@example.com',
        passwordHash: 'x',
        profile: { create: { displayName: 'Repo' } },
      },
    });
    userId = user.id;

    // ~0 m, ~150 m, ~1.3 km and ~5.6 km from City Hall (39.9526, -75.1652).
    const places = [
      ['hall', 'City Hall Thai', 39.9526, -75.1652, ['Thai'], 2],
      ['terminal', 'Reading Terminal Pizza', 39.9533, -75.1638, ['Pizza'], 1],
      [
        'rittenhouse',
        'Rittenhouse Thai',
        39.9496,
        -75.1802,
        ['Thai', 'Vegan'],
        3,
      ],
      ['manayunk', 'Manayunk Thai', 39.9989, -75.2044, ['Thai'], 2],
    ] as const;
    for (const [
      key,
      name,
      latitude,
      longitude,
      cuisines,
      priceLevel,
    ] of places) {
      ids[key] = await restaurants.create({
        name,
        city: 'Philadelphia',
        state: 'PA',
        latitude,
        longitude,
        priceLevel,
        categories: ['Restaurants'],
        cuisines: [...cuisines],
      } as Parameters<RestaurantsRepository['create']>[0]);
    }
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  describe('geography', () => {
    it('keeps the geography(Point, 4326) column in step with lat/lng (trigger)', async () => {
      await prisma.restaurant.update({
        where: { id: ids.terminal },
        data: { latitude: 39.9534 },
      });
      const [row] = await prisma.$queryRaw<{ wkt: string; srid: number }[]>`
        SELECT ST_AsText(location::geometry) AS wkt, ST_SRID(location::geometry) AS srid
        FROM "Restaurant" WHERE id = ${ids.terminal}::uuid`;
      expect(row).toEqual({ wkt: 'POINT(-75.1638 39.9534)', srid: 4326 });
    });

    it('filters by radius with ST_DWithin and sorts by ST_Distance', async () => {
      const page = await restaurants.nearby(
        query({ lat: 39.9526, lng: -75.1652, radiusKm: 2 }),
      );
      expect(page.items.map((r) => r.id)).toEqual([
        ids.hall,
        ids.terminal,
        ids.rittenhouse,
      ]);
      const meters = page.items.map((r) => r.distanceMeters ?? -1);
      expect(meters[0]).toBe(0);
      expect(meters[1]).toBeGreaterThan(100);
      expect(meters[2]).toBeGreaterThan(1200);
      expect(meters[2]).toBeLessThan(1500);
    });

    it('combines the radius with cuisine (M:N) and price filters', async () => {
      const thai = await restaurants.nearby(
        query({
          lat: 39.9526,
          lng: -75.1652,
          radiusKm: 10,
          cuisine: 'thai',
          maxPrice: 2,
        }),
      );
      expect(thai.items.map((r) => r.id)).toEqual([ids.hall, ids.manayunk]);
    });

    it('pages by (distance, id) with no gaps or repeats', async () => {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await restaurants.nearby(
          query({
            lat: 39.9526,
            lng: -75.1652,
            radiusKm: 10,
            limit: 1,
            cursor,
          }),
        );
        seen.push(...page.items.map((r) => r.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toEqual([
        ids.hall,
        ids.terminal,
        ids.rittenhouse,
        ids.manayunk,
      ]);
    });

    it('uses the GiST index for the radius filter', async () => {
      await prisma.$executeRawUnsafe('SET enable_seqscan = off');
      const plan = await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN SELECT id FROM "Restaurant"
         WHERE ST_DWithin(location, ST_SetSRID(ST_MakePoint(-75.1652, 39.9526), 4326)::geography, 2000)`,
      );
      await prisma.$executeRawUnsafe('RESET enable_seqscan');
      expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain(
        'Restaurant_location_idx',
      );
    });
  });

  describe('soft delete', () => {
    it('hides a deactivated restaurant from reads but keeps the row', async () => {
      expect(await restaurants.softDelete(ids.manayunk)).toBe(true);
      expect(await restaurants.softDelete(ids.manayunk)).toBe(false);
      expect(await restaurants.findById(ids.manayunk)).toBeNull();
      expect(
        await restaurants.findById(ids.manayunk, { withDeleted: true }),
      ).not.toBeNull();
      const near = await restaurants.nearby(
        query({ lat: 39.9526, lng: -75.1652, radiusKm: 10 }),
      );
      expect(near.items.map((r) => r.id)).not.toContain(ids.manayunk);
      const browse = await restaurants.browse(query({ cuisine: 'thai' }));
      expect(browse.items.map((r) => r.id)).not.toContain(ids.manayunk);

      expect(await restaurants.restore(ids.manayunk)).toBe(true);
      expect(await restaurants.findById(ids.manayunk)).not.toBeNull();
    });
  });

  describe('normalization and taxonomy', () => {
    it('stores each cuisine once and links restaurants through the join table', async () => {
      const thai = await prisma.cuisine.findUniqueOrThrow({
        where: { slug: 'thai' },
        include: { _count: { select: { restaurants: true } } },
      });
      expect(thai._count.restaurants).toBe(3);
      expect(await prisma.cuisine.count({ where: { name: 'Thai' } })).toBe(1);
    });

    it('replaces the taxonomy in the same transaction as the update', async () => {
      await restaurants.update(ids.terminal, {
        cuisines: ['Pizza', 'Italian'],
      });
      const row = await restaurants.findById(ids.terminal);
      expect(row?.cuisines.map((c) => c.cuisine.name).sort()).toEqual([
        'Italian',
        'Pizza',
      ]);
    });

    it('rolls back the restaurant when a later statement in the transaction fails', async () => {
      const before = await prisma.restaurant.count();
      await rejectsWith(
        restaurants.create({
          name: 'Half Written',
          city: 'Philadelphia',
          state: 'PA',
          latitude: 39.95,
          longitude: -75.16,
          categories: ['Restaurants'],
          // Inserted after the restaurant row; too long for the unique index.
          cuisines: [randomBytes(8000).toString('hex')],
        } as Parameters<RestaurantsRepository['create']>[0]),
        /index row|too long|exceeds/i,
      );
      expect(await prisma.restaurant.count()).toBe(before);
    });
  });

  describe('constraints', () => {
    it('rejects values outside CHECK constraints', async () => {
      await rejectsWith(
        prisma.review.create({
          data: { userId, restaurantId: ids.hall, rating: 6 },
        }),
        /Review_rating_range/,
      );
      await rejectsWith(
        prisma.restaurant.update({
          where: { id: ids.hall },
          data: { priceLevel: 5 },
        }),
        /Restaurant_priceLevel_range/,
      );
      await rejectsWith(
        prisma.restaurant.update({
          where: { id: ids.hall },
          data: { latitude: 91 },
        }),
        /Restaurant_coordinates_range/,
      );
      await rejectsWith(
        prisma.menuItem.create({
          data: {
            name: 'Bad',
            priceCents: -1,
            menu: { create: { restaurantId: ids.hall, name: 'Lunch' } },
          },
        }),
        /MenuItem_price_nonnegative/,
      );
      await rejectsWith(
        prisma.userPreference.create({
          data: { userId, priceLevels: [1, 7], homeLatitude: 40 },
        }),
        /UserPreference_(priceLevels_domain|home_pair)/,
      );
    });

    it('allows a rating value only on RATING interactions, within 1..5', async () => {
      const base = { userId, restaurantId: ids.hall, clientEventId: null };
      await rejectsWith(
        prisma.interaction.create({
          data: { ...base, type: 'CLICK', value: 3 },
        }),
        /Interaction_value_only_for_rating/,
      );
      await rejectsWith(
        prisma.interaction.create({ data: { ...base, type: 'RATING' } }),
        /Interaction_value_only_for_rating/,
      );
      await rejectsWith(
        prisma.interaction.create({
          data: { ...base, type: 'RATING', value: 9 },
        }),
        /Interaction_value_range/,
      );
      await rejectsWith(
        prisma.interaction.create({
          data: {
            ...base,
            type: 'VIEW',
            occurredAt: new Date(Date.now() + 86_400_000),
          },
        }),
        /Interaction_occurredAt_not_future/,
      );
    });

    it('enforces unique keys and foreign keys', async () => {
      await prisma.review.create({
        data: { userId, restaurantId: ids.hall, rating: 4 },
      });
      await rejectsWith(
        prisma.review.create({
          data: { userId, restaurantId: ids.hall, rating: 5 },
        }),
        /Unique constraint/i,
      );
      await rejectsWith(
        prisma.savedRestaurant.create({
          data: { userId, restaurantId: randomUUID() },
        }),
        /Foreign key constraint/i,
      );
    });

    it('maintains ratingAvg from Yelp and HUNGREZY ratings (trigger)', async () => {
      await prisma.restaurant.update({
        where: { id: ids.hall },
        data: {
          yelpStars: 3,
          yelpReviewCount: 3,
          ratingSum: 4,
          ratingCount: 1,
        },
      });
      const row = await prisma.restaurant.findUniqueOrThrow({
        where: { id: ids.hall },
      });
      expect(row.ratingAvg).toBeCloseTo((3 * 3 + 4) / 4, 6);
    });
  });

  describe('interaction ingestion and recommendation tracking', () => {
    const requestId = randomUUID();

    it('logs a request with its served items in one transaction', async () => {
      await log.record({
        id: requestId,
        userId,
        kind: 'PERSONALIZED',
        modelVersion: 'repo-test-v1',
        k: 2,
        fallback: false,
        usedLocation: true,
        radiusKm: 5,
        latencyMs: 12,
        items: [
          {
            restaurantId: ids.hall,
            position: 1,
            score: 0.9,
            source: 'CONTENT',
          },
          {
            restaurantId: ids.terminal,
            position: 2,
            score: 0.7,
            source: 'COLLABORATIVE',
          },
        ],
      });
      const row = await prisma.recommendationRequest.findUniqueOrThrow({
        where: { id: requestId },
        include: {
          impressions: { orderBy: { position: 'asc' } },
          modelVersion: true,
        },
      });
      expect(row.modelVersion?.version).toBe('repo-test-v1');
      expect(
        row.impressions.map((i) => [i.position, i.source, i.exposedAt]),
      ).toEqual([
        [1, 'CONTENT', null],
        [2, 'COLLABORATIVE', null],
      ]);
    });

    it('rejects an item listed twice in one request (unique requestId + restaurantId)', async () => {
      await rejectsWith(
        log.record({
          id: randomUUID(),
          userId,
          kind: 'PERSONALIZED',
          modelVersion: null,
          k: 2,
          fallback: true,
          usedLocation: false,
          latencyMs: 1,
          items: [
            {
              restaurantId: ids.hall,
              position: 1,
              score: 1,
              source: 'POPULARITY_FALLBACK',
            },
            {
              restaurantId: ids.hall,
              position: 2,
              score: 1,
              source: 'POPULARITY_FALLBACK',
            },
          ],
        }),
        /Unique constraint/i,
      );
      // The request row was rolled back with its impressions.
      expect(await prisma.recommendationRequest.count()).toBe(1);
    });

    it('dedupes retried events and records the first actual exposure', async () => {
      const shownAt = new Date(Date.now() - 60_000);
      const event = {
        userId,
        restaurantId: ids.hall,
        type: 'IMPRESSION' as const,
        clientEventId: randomUUID(),
        occurredAt: shownAt,
        surface: 'RECOMMENDATION' as const,
        requestId,
        position: 1,
      };
      expect(await interactions.ingest([event])).toEqual({ inserted: 1 });
      expect(
        await interactions.ingest([
          event,
          { ...event, clientEventId: randomUUID(), occurredAt: new Date() },
        ]),
      ).toEqual({ inserted: 1 });

      const items = await prisma.recommendationImpression.findMany({
        where: { requestId },
        orderBy: { position: 'asc' },
      });
      // Position 1 keeps its first exposure time; position 2 was served, never seen.
      expect(items.map((i) => i.exposedAt?.getTime() ?? null)).toEqual([
        shownAt.getTime(),
        null,
      ]);
    });

    it('stores feedback once per item and implies a DISMISS for NOT_INTERESTED', async () => {
      for (let i = 0; i < 2; i++) {
        await log.saveFeedback({
          requestId,
          userId,
          restaurantId: ids.terminal,
          type: 'NOT_INTERESTED',
        });
      }
      expect(
        await prisma.recommendationFeedback.count({ where: { requestId } }),
      ).toBe(1);
      expect(
        await prisma.interaction.count({
          where: { userId, type: 'DISMISS', restaurantId: ids.terminal },
        }),
      ).toBe(1);
      expect(await interactions.excludedRestaurantIds(userId)).toContain(
        ids.terminal,
      );
    });

    it('erases a user: personal rows cascade, recommendation logs are kept anonymously', async () => {
      await prisma.user.delete({ where: { id: userId } });
      expect(await prisma.interaction.count({ where: { userId } })).toBe(0);
      expect(await prisma.review.count({ where: { userId } })).toBe(0);
      expect(
        await prisma.recommendationFeedback.count({ where: { userId } }),
      ).toBe(0);
      expect(await prisma.userProfile.count({ where: { userId } })).toBe(0);
      const request = await prisma.recommendationRequest.findUniqueOrThrow({
        where: { id: requestId },
        include: { impressions: true },
      });
      expect(request.userId).toBeNull();
      expect(request.impressions).toHaveLength(2);
    });
  });
});
