import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AuthService } from '../src/auth/auth.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Edge cases of the recommendation workflow, each from a clean user. The ML
 * service is down in this suite (vitest.config.e2e.ts), so every feed is the
 * backend's popularity fallback; ml-integration covers the ML path.
 */
describe('Recommendation scenarios (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let adminToken: string;
  const ids: Record<string, string> = {};
  const API = '/api/v1';
  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  let n = 0;
  // Through the service, not POST /auth/register: that route is rate limited
  // to 5 a minute per client, and this suite needs more users than that.
  const newUser = () =>
    app.get(AuthService).register({
      email: `scenario${++n}@example.com`,
      password: 'correct horse',
      displayName: `S${n}`,
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.$executeRawUnsafe(
      'TRUNCATE "User", "Restaurant", "Category", "Cuisine", "ModelVersion" CASCADE',
    );
    const admin = await newUser();
    await prisma.user.update({
      where: { id: admin.user.id },
      data: { role: 'ADMIN' },
    });
    adminToken = (
      await app
        .get(AuthService)
        .login({ email: 'scenario1@example.com', password: 'correct horse' })
    ).accessToken;

    // [key, cuisine, Yelp reviews, stars, open]
    for (const [key, cuisine, yelpReviewCount, yelpStars, isOpen] of [
      ['popular', 'Thai', 900, 4.5, true],
      ['quiet', 'Thai', 5, 3, true],
      ['unreviewed', 'Mexican', 0, null, true],
      ['closed', 'Thai', 2000, 4, false],
    ] as const) {
      const res = await http()
        .post(`${API}/restaurants`)
        .set(auth(adminToken))
        .send({
          name: `Place ${key}`,
          city: 'Philadelphia',
          state: 'PA',
          latitude: 39.9526,
          longitude: -75.1652,
          categories: ['Restaurants'],
          cuisines: [cuisine],
        })
        .expect(201);
      ids[key] = res.body.id;
      await prisma.restaurant.update({
        where: { id: res.body.id },
        data: { yelpReviewCount, yelpStars, isOpen },
      });
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  const feed = (token: string, query: Record<string, unknown> = {}) =>
    http().get(`${API}/recommendations`).query(query).set(auth(token));

  it('serves a brand-new user (no preferences, no history) the popular open places', async () => {
    const user = await newUser();
    const res = await feed(user.accessToken, { k: 10 }).expect(200);
    const served = res.body.items.map(
      (i: { restaurant: { id: string } }) => i.restaurant.id,
    );
    expect(res.body.fallback).toBe(true);
    expect(served[0]).toBe(ids.popular);
    expect(served).not.toContain(ids.closed);
    expect(new Set(served).size).toBe(served.length);
    expect(
      res.body.items.every(
        (i: { source: string }) => i.source === 'POPULARITY_FALLBACK',
      ),
    ).toBe(true);
    // Generating a list is not exposure: nothing is marked seen yet.
    const logged = await prisma.recommendationImpression.findMany({
      where: { requestId: res.body.requestId },
    });
    expect(logged.length).toBe(served.length);
    expect(logged.every((i) => i.exposedAt === null)).toBe(true);
  });

  it('applies onboarding preferences for a user with no interaction history', async () => {
    const user = await newUser();
    await http()
      .put(`${API}/users/me/preferences`)
      .set(auth(user.accessToken))
      .send({ cuisines: ['Mexican'] })
      .expect(200);
    const res = await feed(user.accessToken, { k: 10 }).expect(200);
    // The preferred cuisine first; preferences are soft, so the list is then
    // topped up with the best of the rest.
    expect(
      res.body.items.map(
        (i: { restaurant: { id: string } }) => i.restaurant.id,
      ),
    ).toEqual([ids.unreviewed, ids.popular, ids.quiet]);
    // An explicit filter is a hard rule, also for the fallback top-up.
    const thai = await feed(user.accessToken, { category: 'Thai' }).expect(200);
    expect(
      thai.body.items.map(
        (i: { restaurant: { id: string } }) => i.restaurant.id,
      ),
    ).toEqual([ids.popular, ids.quiet]);
  });

  it('serves a restaurant with no reviews, with no rating rather than zero', async () => {
    const res = await http()
      .get(`${API}/restaurants/${ids.unreviewed}`)
      .expect(200);
    expect(res.body.reviewCount ?? res.body.yelpReviewCount ?? 0).toBe(0);
    expect(res.body.ratingAvg ?? null).toBeNull();
  });

  it('returns an empty list, not an error, when nothing matches', async () => {
    const user = await newUser();
    const res = await feed(user.accessToken, {
      category: 'Nonexistent Cuisine',
    }).expect(200);
    expect(res.body.items).toEqual([]);
    // Far from every restaurant: a valid location with nothing in range.
    const far = await feed(user.accessToken, {
      lat: 34.05,
      lng: -118.24,
      radiusKm: 5,
    }).expect(200);
    expect(far.body.items).toEqual([]);
  });

  it('rejects invalid locations with a structured 400', async () => {
    const user = await newUser();
    for (const query of [
      { lat: 200, lng: 0 },
      { lat: 0, lng: -181 },
      { lat: 39.95 }, // latitude without longitude
      { lat: 'north', lng: 0 },
      { lat: 39.95, lng: -75.16, radiusKm: 0 },
    ]) {
      const res = await feed(user.accessToken, query).expect(400);
      expect(res.body).toMatchObject({
        statusCode: 400,
        code: 'validation_failed',
        requestId: expect.any(String),
      });
    }
  });

  it('counts a duplicated interaction event once, when a batch is retried', async () => {
    const user = await newUser();
    const list = await feed(user.accessToken, { k: 3 }).expect(200);
    const event = {
      clientEventId: '0b7f6a8e-5a43-4b1e-9d1e-2b0c2f6e0001',
      restaurantId: list.body.items[0].restaurant.id,
      type: 'IMPRESSION',
      surface: 'RECOMMENDATION',
      requestId: list.body.requestId,
      position: 1,
    };
    // The same id twice in one batch is a client bug, rejected outright.
    await http()
      .post(`${API}/interactions`)
      .set(auth(user.accessToken))
      .send({ events: [event, event] })
      .expect(400);
    const res = await http()
      .post(`${API}/interactions`)
      .set(auth(user.accessToken))
      .send({ events: [event] })
      .expect(202);
    expect(res.body.inserted).toBe(1);
    const again = await http()
      .post(`${API}/interactions`)
      .set(auth(user.accessToken))
      .send({ events: [event] })
      .expect(202);
    expect(again.body).toMatchObject({ inserted: 0, duplicates: 1 });
    expect(
      await prisma.interaction.count({ where: { userId: user.user.id } }),
    ).toBe(1);
  });
});
