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
    await prisma.$executeRawUnsafe('TRUNCATE "User", "Restaurant" CASCADE');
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

  it('stores onboarding preferences', async () => {
    const res = await http()
      .put(`${API}/users/me/preferences`)
      .set(auth(alice.accessToken))
      .send({
        cuisines: ['Thai', 'Thai'],
        homeLatitude: 39.9526,
        homeLongitude: -75.1652,
        maxDistanceKm: 5,
      })
      .expect(200);
    expect(res.body).toMatchObject({ cuisines: ['Thai'], onboarded: true });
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

    const place = { city: 'Philadelphia', state: 'PA', categories: ['Thai'] };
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

  it('falls back to popularity when the ML service is down, skipping reviewed places', async () => {
    const res = await http()
      .get(`${API}/recommendations`)
      .query({ k: 5 })
      .set(auth(alice.accessToken))
      .expect(200);
    expect(res.body.fallback).toBe(true);
    expect(res.body.modelVersion).toBeNull();
    const ids = res.body.items.map(
      (item: { restaurant: { id: string } }) => item.restaurant.id,
    );
    // Reviewed (excluded) and out-of-radius (5 km preference) restaurants are left out.
    expect(ids).toEqual([restaurantIds[1]]);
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
  });
});
