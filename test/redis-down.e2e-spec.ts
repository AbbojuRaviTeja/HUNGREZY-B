import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';

/**
 * Redis is configured but unreachable (nothing listens on port 1). The cache
 * is an optimisation: every request must still succeed, each cache call
 * bounded by CACHE_OP_TIMEOUT_MS, and readiness reports the cache degraded
 * without taking the instance out of rotation.
 */
describe('Redis unavailable (e2e)', () => {
  let app: INestApplication<App>;
  const API = '/api/v1';

  beforeAll(async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:1';
    process.env.CACHE_OP_TIMEOUT_MS = '100';
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { PrismaService } = await import('../src/prisma/prisma.service.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    await app
      .get(PrismaService)
      .$executeRawUnsafe('TRUNCATE "User", "Restaurant", "Cuisine" CASCADE');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('stays ready, with the cache reported degraded', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(res.body.info.cache).toMatchObject({
      status: 'up',
      backend: 'redis',
      degraded: true,
    });
  });

  it('serves reads, writes and recommendations without the cache', async () => {
    const http = () => request(app.getHttpServer());
    const reg = await http()
      .post(`${API}/auth/register`)
      .send({
        email: 'nocache@example.com',
        password: 'correct horse',
        displayName: 'No Cache',
      })
      .expect(201);
    const auth = { Authorization: `Bearer ${reg.body.accessToken}` };

    const started = Date.now();
    await http().get(`${API}/cuisines`).expect(200);
    await http().get(`${API}/restaurants`).expect(200);
    await http()
      .put(`${API}/users/me/preferences`)
      .set(auth)
      .send({ cuisines: [], priceLevels: [2] })
      .expect(200);
    const recs = await http()
      .get(`${API}/recommendations`)
      .set(auth)
      .expect(200);
    expect(recs.body.items).toEqual([]); // empty catalog: a valid, empty feed
    // Each cache call gives up after 100 ms; nothing waits on connect retries.
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
