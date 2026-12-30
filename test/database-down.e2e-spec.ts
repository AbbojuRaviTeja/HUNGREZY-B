import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';

/**
 * The database is unreachable (nothing listens on port 1). The app must still
 * start, report itself not ready, and answer requests with a structured 503
 * instead of hanging or leaking driver errors.
 */
describe('Database unavailable (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    // Config is read when the app module is first imported, so set it first.
    process.env.DATABASE_URL =
      'postgresql://hungrezy:hungrezy@127.0.0.1:1/hungrezy';
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('stays live but reports not ready', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
    const ready = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(503);
    expect(ready.body.error?.database ?? ready.body.details?.database).toEqual(
      expect.objectContaining({ status: 'down' }),
    );
  });

  it('answers with 503 database_unavailable and a retry hint', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/restaurants')
      .set('X-Request-ID', 'db-down-1')
      .expect(503);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.body).toMatchObject({
      statusCode: 503,
      code: 'database_unavailable',
      requestId: 'db-down-1',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
  });

  it('fails login the same way rather than as bad credentials', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'a@example.com', password: 'whatever pass' })
      .expect(503);
    expect(res.body.code).toBe('database_unavailable');
  });
});
