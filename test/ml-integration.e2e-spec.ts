import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService as PrismaServiceType } from '../src/prisma/prisma.service.js';

/**
 * Cross-service integration: the real backend calling the real FastAPI ML service
 * (HUNGREZY-ML) over HTTP, with a real PostGIS database.
 *
 * Skipped unless ML_INTEGRATION_URL points at a running ML service loaded with the
 * synthetic test bundle (restaurants b0..b20: b0-b9 pizza, b10-b20 sushi, b7 closed).
 * From HUNGREZY-ML:
 *   uv run python scripts/integration_bundle.py <models-dir>
 *   HUNGREZY_MODEL_DIR=<models-dir> uv run uvicorn hungrezy_ml.service.app:app --port 8000
 * Then here:
 *   ML_INTEGRATION_URL=http://127.0.0.1:8000 npm run test:e2e
 */
const ML_URL = process.env.ML_INTEGRATION_URL;

describe.skipIf(!ML_URL)('Backend <-> ML service integration', () => {
  let app: INestApplication<App>;
  let prisma: PrismaServiceType;
  let token: string;
  const API = '/api/v1';
  const idByYelp = new Map<string, string>();
  let requestId: string;

  beforeAll(async () => {
    // Config is read when the app module is first imported, so set the URL first.
    process.env.ML_SERVICE_URL = ML_URL;
    process.env.ML_TIMEOUT_MS = '5000';
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { PrismaService } = await import('../src/prisma/prisma.service.js');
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

    // The ML bundle's synthetic world: pizza in Philadelphia, sushi in Tampa.
    const { RestaurantsRepository } =
      await import('../src/restaurants/restaurants.repository.js');
    const repository = app.get(RestaurantsRepository);
    for (let i = 0; i <= 20; i++) {
      const id = await repository.create({
        yelpBusinessId: `b${i}`,
        name: `Place ${i}`,
        city: i < 10 ? 'Philadelphia' : 'Tampa',
        state: i < 10 ? 'PA' : 'FL',
        latitude: (i < 10 ? 39.95 : 27.95) + i * 0.001,
        longitude: i < 10 ? -75.16 : -82.45,
        categories:
          i < 10
            ? ['Pizza', 'Italian', 'Restaurants']
            : ['Sushi Bars', 'Japanese', 'Restaurants'],
        cuisines: i < 10 ? ['Pizza', 'Italian'] : ['Sushi Bars', 'Japanese'],
        priceLevel: i < 10 ? 1 : 3,
        isOpen: i !== 7,
      });
      await prisma.restaurant.update({
        where: { id },
        data: { yelpStars: 4, yelpReviewCount: 10 },
      });
    }
    for (const r of await prisma.restaurant.findMany({
      select: { id: true, yelpBusinessId: true },
    })) {
      idByYelp.set(r.yelpBusinessId as string, r.id);
    }

    const res = await request(app.getHttpServer())
      .post(`${API}/auth/register`)
      .send({
        email: 'ml-it@example.com',
        password: 'correct horse',
        displayName: 'IT',
      })
      .expect(201);
    token = res.body.accessToken;
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  const yelpOf = (items: { restaurant: { id: string } }[]) => {
    const yelpById = new Map([...idByYelp].map(([y, id]) => [id, y]));
    return items.map((i) => yelpById.get(i.restaurant.id) as string);
  };

  it('reaches the ML service', async () => {
    const res = await fetch(`${ML_URL}/health`);
    expect(res.ok).toBe(true);
  });

  it('serves ML-ranked, cold-start recommendations from onboarding preferences', async () => {
    await http()
      .put(`${API}/users/me/preferences`)
      .set({ Authorization: `Bearer ${token}` })
      .send({
        cuisines: ['Japanese'],
        priceLevels: [3],
        homeLatitude: 27.96,
        homeLongitude: -82.45,
        maxDistanceKm: 20,
      })
      .expect(200);

    const res = await http()
      .get(`${API}/recommendations`)
      .query({ k: 5 })
      .set({ Authorization: `Bearer ${token}` })
      .expect(200);

    expect(res.body.fallback).toBe(false);
    expect(res.body.modelVersion).toBeTruthy();
    expect(res.body.items).toHaveLength(5);
    // Every item came from the model (CONTENT, COLLABORATIVE, ...), none from
    // the backend's own fallback.
    expect(
      res.body.items.every(
        (i: { source: string }) =>
          i.source !== 'POPULARITY_FALLBACK' && i.source !== 'UNKNOWN',
      ),
    ).toBe(true);
    requestId = res.body.requestId;
    const ids = yelpOf(res.body.items);
    expect(ids.every((y) => Number(y.slice(1)) >= 10)).toBe(true); // sushi cluster
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('never returns the closed restaurant, even when the model ranks it', async () => {
    const res = await http()
      .get(`${API}/recommendations`)
      .query({
        k: 20,
        category: 'Pizza',
        lat: 39.955,
        lng: -75.16,
        radiusKm: 10,
      })
      .set({ Authorization: `Bearer ${token}` })
      .expect(200);
    const ids = yelpOf(res.body.items);
    expect(ids.length).toBeGreaterThan(5);
    expect(ids).not.toContain('b7');
  });

  it('serves ML similar restaurants', async () => {
    const res = await http()
      .get(`${API}/restaurants/${idByYelp.get('b2')}/similar`)
      .query({ k: 3 })
      .expect(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items[0].source).not.toBe('POPULARITY_FALLBACK');
    expect(yelpOf(res.body.items)).not.toContain('b2');
  });

  it('logs the served list with the model version, and marks exposure only when shown', async () => {
    const logged = await prisma.recommendationRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: { impressions: { orderBy: { position: 'asc' } } },
    });
    expect(logged.fallback).toBe(false);
    expect(logged.modelVersionId).toBeTruthy();
    expect(logged.impressions.every((i) => i.exposedAt === null)).toBe(true);

    const first = logged.impressions[0];
    await http()
      .post(`${API}/interactions`)
      .set({ Authorization: `Bearer ${token}` })
      .send({
        events: [
          {
            clientEventId: '3c0e1c1e-8f4f-4c55-a1e0-5f0e0d000001',
            restaurantId: first.restaurantId,
            type: 'IMPRESSION',
            surface: 'RECOMMENDATION',
            requestId,
            position: first.position,
          },
        ],
      })
      .expect(202);
    const shown = await prisma.recommendationImpression.findMany({
      where: { requestId, exposedAt: { not: null } },
    });
    expect(shown.map((i) => i.position)).toEqual([first.position]);
  });

  it('personalises for an existing user from their interaction history', async () => {
    // A user with no stated preferences who saved pizza places.
    const { AuthService } = await import('../src/auth/auth.service.js');
    const user = await app.get(AuthService).register({
      email: 'ml-history@example.com',
      password: 'correct horse',
      displayName: 'History',
    });
    for (const yelp of ['b1', 'b2', 'b3']) {
      await http()
        .put(`${API}/users/me/saved/${idByYelp.get(yelp)}`)
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(200);
    }
    const res = await http()
      .get(`${API}/recommendations`)
      .query({ k: 5 })
      .set({ Authorization: `Bearer ${user.accessToken}` })
      .expect(200);
    expect(res.body.fallback).toBe(false);
    const ids = yelpOf(res.body.items);
    // History alone (no stated cuisines) pulls the list towards pizza.
    expect(ids.filter((y) => Number(y.slice(1)) < 10).length).toBeGreaterThan(
      ids.length / 2,
    );
  });

  it('reports the ML service as ready, with its model version', async () => {
    const res = await http().get('/health/ready').expect(200);
    expect(res.body.info.ml).toMatchObject({
      degraded: false,
      circuit: 'closed',
      modelVersion: expect.any(String),
    });
  });

  it('is refused by the ML service without the shared token', async () => {
    // Only meaningful when the service runs in production mode (as in compose).
    const status = await fetch(`${ML_URL}/models/status`);
    if (!process.env.ML_SERVICE_TOKEN) return;
    expect(status.status).toBe(401);
    const ok = await fetch(`${ML_URL}/models/status`, {
      headers: { authorization: `Bearer ${process.env.ML_SERVICE_TOKEN}` },
    });
    expect(ok.status).toBe(200);
  });
});
