import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * One user journey through the real app and a real PostGIS database
 * (hungrezy_test). Steps run in order and build on each other.
 */
describe('HUNGREZY API (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let http: () => ReturnType<typeof request>;

  let alice: {
    accessToken: string;
    refreshToken: string;
    user: { id: string };
  };
  let adminToken: string;
  const restaurantIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const API = '/api/v1';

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
    http = () => request(app.getHttpServer());
  });

  afterAll(async () => {
    await app?.close();
  });

  it('reports ready when the database is reachable', async () => {
    const res = await http().get('/health/ready').expect(200);
    expect(res.body.status).toBe('ok');
  });

  it('registers a user, and rejects duplicates and invalid bodies', async () => {
    const res = await http()
      .post(`${API}/auth/register`)
      .send({
        email: 'Alice@Example.com',
        password: 'correct horse',
        displayName: 'Alice',
      })
      .expect(201);
    alice = res.body;
    expect(res.body.user.email).toBe('alice@example.com');
    expect(res.body.user).not.toHaveProperty('passwordHash');

    await http()
      .post(`${API}/auth/register`)
      .send({
        email: 'alice@example.com',
        password: 'another one',
        displayName: 'A2',
      })
      .expect(409);

    const bad = await http()
      .post(`${API}/auth/register`)
      .send({ email: 'not-an-email', password: 'short', displayName: '' })
      .expect(400);
    expect(bad.body.message).toBe('Validation failed');
    expect(
      bad.body.details.map((d: { path: string }) => d.path).sort(),
    ).toEqual(['displayName', 'email', 'password']);
  });

  it('requires a bearer token on protected routes', async () => {
    await http().get(`${API}/users/me`).expect(401);
    const res = await http()
      .get(`${API}/users/me`)
      .set(auth(alice.accessToken))
      .expect(200);
    expect(res.body.id).toBe(alice.user.id);
  });

  it('lets only admins create restaurants', async () => {
    const reg = await http()
      .post(`${API}/auth/register`)
      .send({
        email: 'admin@example.com',
        password: 'admin password',
        displayName: 'Admin',
      })
      .expect(201);
    await prisma.user.update({
      where: { id: reg.body.user.id },
      data: { role: 'ADMIN' },
    });
    const login = await http()
      .post(`${API}/auth/login`)
      .send({ email: 'admin@example.com', password: 'admin password' })
      .expect(200);
    adminToken = login.body.accessToken;

    const place = {
      city: 'Philadelphia',
      state: 'PA',
      categories: ['Restaurants'],
      cuisines: ['Thai'],
    };
    await http()
      .post(`${API}/restaurants`)
      .set(auth(alice.accessToken))
      .send({ ...place, name: 'Nope', latitude: 39.95, longitude: -75.16 })
      .expect(403);

    // ~0 m, ~150 m and ~5.6 km from City Hall (39.9526, -75.1652).
    for (const [name, latitude, longitude] of [
      ['City Hall Thai', 39.9526, -75.1652],
      ['Reading Terminal Noodles', 39.9533, -75.1638],
      ['Manayunk Curry', 39.9989, -75.2044],
    ] as const) {
      const res = await http()
        .post(`${API}/restaurants`)
        .set(auth(adminToken))
        .send({ ...place, name, latitude, longitude })
        .expect(201);
      restaurantIds.push(res.body.id);
    }
  });

  it('lists the normalized cuisines and categories publicly', async () => {
    const cuisines = await http().get(`${API}/cuisines`).expect(200);
    expect(cuisines.body).toEqual([
      expect.objectContaining({ name: 'Thai', slug: 'thai' }),
    ]);
    const categories = await http().get(`${API}/categories`).expect(200);
    expect(categories.body.map((c: { slug: string }) => c.slug)).toEqual([
      'restaurants',
    ]);
  });

  it('stores onboarding preferences, linking only known cuisines', async () => {
    const res = await http()
      .put(`${API}/users/me/preferences`)
      .set(auth(alice.accessToken))
      .send({
        cuisines: ['Thai', 'thai'],
        homeLatitude: 39.9526,
        homeLongitude: -75.1652,
        maxDistanceKm: 5,
      })
      .expect(200);
    expect(res.body).toMatchObject({ cuisines: ['Thai'], onboarded: true });

    const bad = await http()
      .put(`${API}/users/me/preferences`)
      .set(auth(alice.accessToken))
      .send({ cuisines: ['Martian'] })
      .expect(400);
    expect(bad.body.details).toEqual([
      expect.objectContaining({ path: 'cuisines', message: 'Martian' }),
    ]);
  });

  it('fills the PostGIS location column from latitude/longitude (trigger)', async () => {
    const rows = await prisma.$queryRaw<{ wkt: string }[]>`
      SELECT ST_AsText(location::geometry) AS wkt FROM "Restaurant" WHERE id = ${restaurantIds[0]}::uuid`;
    expect(rows[0].wkt).toBe('POINT(-75.1652 39.9526)');
  });

  it('finds restaurants near a point, nearest first, with keyset pages', async () => {
    const query = { lat: 39.9526, lng: -75.1652, radiusKm: 1, limit: 1 };
    const page1 = await http()
      .get(`${API}/restaurants`)
      .query(query)
      .expect(200);
    expect(page1.body.items.map((r: { name: string }) => r.name)).toEqual([
      'City Hall Thai',
    ]);
    expect(page1.body.items[0].distanceMeters).toBe(0);
    expect(page1.body.nextCursor).toEqual(expect.any(String));

    const page2 = await http()
      .get(`${API}/restaurants`)
      .query({ ...query, cursor: page1.body.nextCursor })
      .expect(200);
    expect(page2.body.items.map((r: { name: string }) => r.name)).toEqual([
      'Reading Terminal Noodles',
    ]);
    expect(page2.body.items[0].distanceMeters).toBeGreaterThan(100);
    expect(page2.body.items[0].distanceMeters).toBeLessThan(200);
    // Manayunk is outside the 1 km radius, so there is no third page.
    expect(page2.body.nextCursor).toBeNull();
  });

  it('keeps the rating aggregate in step with reviews', async () => {
    const id = restaurantIds[0];
    const review = await http()
      .post(`${API}/restaurants/${id}/reviews`)
      .set(auth(alice.accessToken))
      .send({ rating: 4, text: 'Great pad see ew' })
      .expect(201);
    await http()
      .post(`${API}/restaurants/${id}/reviews`)
      .set(auth(alice.accessToken))
      .send({ rating: 5 })
      .expect(409);

    await http()
      .patch(`${API}/reviews/${review.body.id}`)
      .set(auth(alice.accessToken))
      .send({ rating: 2 })
      .expect(200);

    const details = await http().get(`${API}/restaurants/${id}`).expect(200);
    expect(details.body.rating.hungrezy).toEqual({ average: 2, count: 1 });

    const list = await http()
      .get(`${API}/restaurants/${id}/reviews`)
      .expect(200);
    expect(list.body.items[0].author.displayName).toBe('Alice');
  });

  it('saves idempotently and records one SAVE interaction', async () => {
    const id = restaurantIds[1];
    await http()
      .put(`${API}/users/me/saved/${id}`)
      .set(auth(alice.accessToken))
      .expect(200);
    await http()
      .put(`${API}/users/me/saved/${id}`)
      .set(auth(alice.accessToken))
      .expect(200);

    const saved = await http()
      .get(`${API}/users/me/saved`)
      .set(auth(alice.accessToken))
      .expect(200);
    expect(
      saved.body.items.map(
        (s: { restaurant: { id: string } }) => s.restaurant.id,
      ),
    ).toEqual([id]);
    expect(
      await prisma.interaction.count({
        where: { userId: alice.user.id, type: 'SAVE' },
      }),
    ).toBe(1);
  });

  let requestId: string;

  it('falls back to popularity when the ML service is down, and logs what it served', async () => {
    const res = await http()
      .get(`${API}/recommendations`)
      .query({ k: 5 })
      .set(auth(alice.accessToken))
      .expect(200);
    expect(res.body.fallback).toBe(true);
    expect(res.body.modelVersion).toBeNull();
    // Reviewed (excluded) and out-of-radius (5 km preference) restaurants are left out.
    expect(
      res.body.items.map(
        (item: {
          position: number;
          restaurant: { id: string };
          source: string;
        }) => [item.position, item.restaurant.id, item.source],
      ),
    ).toEqual([[1, restaurantIds[1], 'POPULARITY_FALLBACK']]);
    requestId = res.body.requestId;

    const logged = await prisma.recommendationRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: { impressions: true },
    });
    expect(logged).toMatchObject({
      userId: alice.user.id,
      kind: 'PERSONALIZED',
      fallback: true,
      usedLocation: true,
      radiusKm: 5,
    });
    // No coordinates are stored with the log, only that a location was used.
    expect(logged).not.toHaveProperty('latitude');
    expect(logged.impressions).toEqual([
      expect.objectContaining({
        position: 1,
        restaurantId: restaurantIds[1],
        source: 'POPULARITY_FALLBACK',
        exposedAt: null,
      }),
    ]);
  });

  it('ingests interaction events idempotently and marks actual exposure', async () => {
    const impression = {
      clientEventId: '6f1d9c56-0d1b-4a55-9a43-0e7a1f0c0001',
      restaurantId: restaurantIds[1],
      type: 'IMPRESSION',
      surface: 'RECOMMENDATION',
      requestId,
      position: 1,
    };
    const click = {
      ...impression,
      clientEventId: '6f1d9c56-0d1b-4a55-9a43-0e7a1f0c0002',
      type: 'CLICK',
    };
    const first = await http()
      .post(`${API}/interactions`)
      .set(auth(alice.accessToken))
      .send({ events: [impression, click] })
      .expect(202);
    expect(first.body).toEqual({ received: 2, inserted: 2, duplicates: 0 });

    // A client retry of the same batch inserts nothing.
    const retry = await http()
      .post(`${API}/interactions`)
      .set(auth(alice.accessToken))
      .send({ events: [impression, click] })
      .expect(202);
    expect(retry.body).toEqual({ received: 2, inserted: 0, duplicates: 2 });

    const shown = await prisma.recommendationImpression.findUniqueOrThrow({
      where: { requestId_position: { requestId, position: 1 } },
    });
    expect(shown.exposedAt).toBeInstanceOf(Date);

    // Events must carry an id, and may not point at someone else's list.
    const { clientEventId: _omit, ...noId } = click;
    await http()
      .post(`${API}/interactions`)
      .set(auth(alice.accessToken))
      .send({ events: [noId] })
      .expect(400);
    await http()
      .post(`${API}/interactions`)
      .set(auth(adminToken))
      .send({
        events: [
          { ...click, clientEventId: '6f1d9c56-0d1b-4a55-9a43-0e7a1f0c0003' },
        ],
      })
      .expect(400);
  });

  it('accepts feedback only on served items and records the implied dismissal', async () => {
    await http()
      .post(`${API}/recommendations/${requestId}/feedback`)
      .set(auth(alice.accessToken))
      .send({ restaurantId: restaurantIds[2], type: 'LIKE' })
      .expect(400);
    await http()
      .post(`${API}/recommendations/${requestId}/feedback`)
      .set(auth(adminToken))
      .send({ restaurantId: restaurantIds[1], type: 'LIKE' })
      .expect(404);

    const res = await http()
      .post(`${API}/recommendations/${requestId}/feedback`)
      .set(auth(alice.accessToken))
      .send({ restaurantId: restaurantIds[1], type: 'NOT_INTERESTED' })
      .expect(201);
    expect(res.body).toMatchObject({ requestId, type: 'NOT_INTERESTED' });
    expect(
      await prisma.interaction.count({
        where: { userId: alice.user.id, type: 'DISMISS' },
      }),
    ).toBe(1);

    // The dismissed restaurant no longer comes back.
    const next = await http()
      .get(`${API}/recommendations`)
      .query({ k: 5 })
      .set(auth(alice.accessToken))
      .expect(200);
    expect(next.body.items).toEqual([]);
  });

  it('shows the recommendation history with exposure and feedback', async () => {
    const res = await http()
      .get(`${API}/recommendations/history`)
      .query({ limit: 1 })
      .set(auth(alice.accessToken))
      .expect(200);
    expect(res.body.nextCursor).toEqual(expect.any(String));
    const older = await http()
      .get(`${API}/recommendations/history`)
      .query({ limit: 1, cursor: res.body.nextCursor })
      .set(auth(alice.accessToken))
      .expect(200);
    expect(older.body.items[0]).toMatchObject({
      requestId,
      kind: 'PERSONALIZED',
      items: [
        expect.objectContaining({
          position: 1,
          exposed: true,
          feedback: 'NOT_INTERESTED',
        }),
      ],
    });
  });

  it('serves a public profile without the email', async () => {
    await http()
      .patch(`${API}/users/me/profile`)
      .set(auth(alice.accessToken))
      .send({ bio: 'Noodle fan', homeCity: 'Philadelphia' })
      .expect(200);
    const res = await http()
      .get(`${API}/profiles/${alice.user.id}`)
      .expect(200);
    expect(res.body).toMatchObject({ displayName: 'Alice', bio: 'Noodle fan' });
    expect(JSON.stringify(res.body)).not.toContain('alice@example.com');
  });

  it('manages menus with priced items', async () => {
    const id = restaurantIds[0];
    await http()
      .post(`${API}/restaurants/${id}/menus`)
      .set(auth(adminToken))
      .send({
        name: 'Dinner',
        items: [
          { name: 'Pad See Ew', priceCents: 1450 },
          { name: 'Tofu Larb', priceCents: 1250, dietaryTags: ['vegan'] },
        ],
      })
      .expect(201);
    await http()
      .post(`${API}/restaurants/${id}/menus`)
      .set(auth(adminToken))
      .send({ name: 'Dinner', items: [] })
      .expect(409);
    const menus = await http()
      .get(`${API}/restaurants/${id}/menus`)
      .expect(200);
    expect(
      menus.body[0].items.map((i: { priceCents: number }) => i.priceCents),
    ).toEqual([1450, 1250]);
  });

  it('deactivates and restores a restaurant (soft delete)', async () => {
    const id = restaurantIds[2];
    await http()
      .delete(`${API}/restaurants/${id}`)
      .set(auth(adminToken))
      .expect(204);
    await http().get(`${API}/restaurants/${id}`).expect(404);
    const list = await http().get(`${API}/restaurants`).expect(200);
    expect(list.body.items.map((r: { id: string }) => r.id)).not.toContain(id);
    // The row and its history are still there.
    expect(await prisma.restaurant.count({ where: { id } })).toBe(1);

    await http()
      .post(`${API}/restaurants/${id}/restore`)
      .set(auth(adminToken))
      .expect(200);
    await http().get(`${API}/restaurants/${id}`).expect(200);
  });

  it('pages by rating with a keyset cursor tied to its sort', async () => {
    const page1 = await http()
      .get(`${API}/restaurants`)
      .query({ sort: 'rating', limit: 1 })
      .expect(200);
    // Only the reviewed restaurant has a rating; unrated ones are left out.
    expect(page1.body.items.map((r: { id: string }) => r.id)).toEqual([
      restaurantIds[0],
    ]);
    expect(page1.body.nextCursor).toBeNull();

    const byName = await http()
      .get(`${API}/restaurants`)
      .query({ sort: 'name', limit: 2 })
      .expect(200);
    await http()
      .get(`${API}/restaurants`)
      .query({ sort: 'popular', cursor: byName.body.nextCursor })
      .expect(400);
    const rest = await http()
      .get(`${API}/restaurants`)
      .query({ sort: 'name', limit: 2, cursor: byName.body.nextCursor })
      .expect(200);
    expect(
      [...byName.body.items, ...rest.body.items].map(
        (r: { name: string }) => r.name,
      ),
    ).toEqual(['City Hall Thai', 'Manayunk Curry', 'Reading Terminal Noodles']);
  });

  it('echoes or assigns an X-Request-ID', async () => {
    const mine = await http()
      .get('/health/live')
      .set('X-Request-ID', 'trace-abc-123')
      .expect(200);
    expect(mine.headers['x-request-id']).toBe('trace-abc-123');
    const assigned = await http().get('/health/live').expect(200);
    expect(assigned.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const first = await http()
      .post(`${API}/auth/refresh`)
      .send({ refreshToken: alice.refreshToken })
      .expect(200);
    // Replaying the spent token is treated as theft...
    await http()
      .post(`${API}/auth/refresh`)
      .send({ refreshToken: alice.refreshToken })
      .expect(401);
    // ...and kills the token issued from it too.
    await http()
      .post(`${API}/auth/refresh`)
      .send({ refreshToken: first.body.refreshToken })
      .expect(401);
  });

  it('restricts analytics to admins', async () => {
    await http()
      .get(`${API}/analytics/overview`)
      .set(auth(alice.accessToken))
      .expect(403);
    const res = await http()
      .get(`${API}/analytics/overview`)
      .set(auth(adminToken))
      .expect(200);
    expect(res.body.restaurants).toBe(3);
    expect(res.body.reviews).toBe(1);

    const ctr = await http()
      .get(`${API}/analytics/recommendations/ctr`)
      .set(auth(adminToken))
      .expect(200);
    expect(ctr.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'PERSONALIZED',
          served: 1,
          exposed: 1,
          clicks: 1,
          ctr: 1,
        }),
      ]),
    );
  });

  it('lets a user delete their account, keeping anonymised recommendation logs', async () => {
    await http()
      .delete(`${API}/users/me`)
      .set(auth(alice.accessToken))
      .send({ password: 'correct horse' })
      .expect(204);
    expect(
      await prisma.interaction.count({ where: { userId: alice.user.id } }),
    ).toBe(0);
    const log = await prisma.recommendationRequest.findUniqueOrThrow({
      where: { id: requestId },
    });
    expect(log.userId).toBeNull();
  });
});
