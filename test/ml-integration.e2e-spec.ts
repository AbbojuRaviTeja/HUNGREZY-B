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
    await prisma.$executeRawUnsafe('TRUNCATE "User", "Restaurant" CASCADE');

    // All within ~2 km of Philadelphia City Hall, so the distance filter keeps them.
    await prisma.restaurant.createMany({
      data: Array.from({ length: 21 }, (_, i) => ({
        yelpBusinessId: `b${i}`,
        name: `Place ${i}`,
        city: 'Philadelphia',
        state: 'PA',
        latitude: 39.9526 + i * 0.001,
        longitude: -75.1652,
        categories:
          i < 10
            ? ['Pizza', 'Italian', 'Restaurants']
            : ['Sushi Bars', 'Japanese', 'Restaurants'],
        priceLevel: i < 10 ? 1 : 3,
        isOpen: i !== 7,
        yelpStars: 4,
        yelpReviewCount: 10,
      })),
    });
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
        homeLatitude: 39.9526,
        homeLongitude: -75.1652,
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
    expect(
      res.body.items.every((i: { source: string }) => i.source === 'ml'),
    ).toBe(true);
    const ids = yelpOf(res.body.items);
    expect(ids.every((y) => Number(y.slice(1)) >= 10)).toBe(true); // sushi cluster
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('never returns the closed restaurant, even when the model ranks it', async () => {
    const res = await http()
      .get(`${API}/recommendations`)
      .query({ k: 20, category: 'Pizza' })
      .set({ Authorization: `Bearer ${token}` })
      .expect(200);
    expect(yelpOf(res.body.items)).not.toContain('b7');
  });

  it('serves ML similar restaurants', async () => {
    const res = await http()
      .get(`${API}/restaurants/${idByYelp.get('b2')}/similar`)
      .query({ k: 3 })
      .expect(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items[0].source).toBe('ml');
    expect(yelpOf(res.body.items)).not.toContain('b2');
  });
});
