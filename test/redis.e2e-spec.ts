import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { AppCache as AppCacheType } from '../src/cache/app-cache.service.js';

/**
 * Two API instances sharing one real Redis, as in production. Skipped unless
 * REDIS_TEST_URL is set; use a database index of its own, for example
 *   REDIS_TEST_URL=redis://localhost:6379/15 npm run test:e2e
 */
const REDIS_URL = process.env.REDIS_TEST_URL;

describe.skipIf(!REDIS_URL)('Shared Redis cache (e2e)', () => {
  let a: INestApplication<App>;
  let b: INestApplication<App>;
  let cacheB: AppCacheType;
  let adminToken: string;
  const API = '/api/v1';

  beforeAll(async () => {
    process.env.REDIS_URL = REDIS_URL;
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { PrismaService } = await import('../src/prisma/prisma.service.js');
    const { AppCache } = await import('../src/cache/app-cache.service.js');
    const boot = async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      const app = moduleRef.createNestApplication<INestApplication<App>>();
      configureApp(app);
      return app.init();
    };
    a = await boot();
    b = await boot();
    cacheB = b.get(AppCache);
    const prisma = a.get(PrismaService);
    await prisma.$executeRawUnsafe(
      'TRUNCATE "User", "Restaurant", "Cuisine", "Category" CASCADE',
    );
    const reg = await request(a.getHttpServer())
      .post(`${API}/auth/register`)
      .send({
        email: 'cache-admin@example.com',
        password: 'admin password',
        displayName: 'Admin',
      })
      .expect(201);
    await prisma.user.update({
      where: { id: reg.body.user.id },
      data: { role: 'ADMIN' },
    });
    adminToken = (
      await request(a.getHttpServer())
        .post(`${API}/auth/login`)
        .send({ email: 'cache-admin@example.com', password: 'admin password' })
        .expect(200)
    ).body.accessToken;
  });

  afterAll(async () => {
    await a?.close();
    await b?.close();
  });

  it('reports the Redis cache as healthy', async () => {
    const res = await request(a.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(res.body.info.cache).toMatchObject({
      backend: 'redis',
      degraded: false,
    });
  });

  it('shares cached details across instances and invalidates them on update', async () => {
    const auth = { Authorization: `Bearer ${adminToken}` };
    const created = await request(a.getHttpServer())
      .post(`${API}/restaurants`)
      .set(auth)
      .send({
        name: 'Cached Thai',
        city: 'Philadelphia',
        state: 'PA',
        latitude: 39.95,
        longitude: -75.16,
        categories: ['Restaurants'],
        cuisines: ['Thai'],
      })
      .expect(201);
    const id: string = created.body.id;

    await request(a.getHttpServer())
      .get(`${API}/restaurants/${id}`)
      .expect(200);
    // Instance B sees what instance A cached.
    const { restaurantCacheKey } = await import('../src/cache/cache-keys.js');
    expect(await cacheB.get(restaurantCacheKey(id))).toMatchObject({
      name: 'Cached Thai',
    });

    await request(b.getHttpServer())
      .patch(`${API}/restaurants/${id}`)
      .set(auth)
      .send({ name: 'Renamed Thai' })
      .expect(200);
    const fresh = await request(a.getHttpServer())
      .get(`${API}/restaurants/${id}`)
      .expect(200);
    expect(fresh.body.name).toBe('Renamed Thai');
  });

  it('bumps the user generation in Redis when preferences change', async () => {
    const reg = await request(a.getHttpServer())
      .post(`${API}/auth/register`)
      .send({
        email: 'cache-user@example.com',
        password: 'correct horse',
        displayName: 'User',
      })
      .expect(201);
    const scope = `recs:user:${reg.body.user.id}`;
    const before = await cacheB.generation(scope);
    await request(a.getHttpServer())
      .put(`${API}/users/me/preferences`)
      .set({ Authorization: `Bearer ${reg.body.accessToken}` })
      .send({ cuisines: ['Thai'] })
      .expect(200);
    expect(await cacheB.generation(scope)).not.toBe(before);
  });
});
