import { ConsoleLogger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { configureApp } from './app.setup.js';
import type { Env } from './config/env.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
    // Structured JSON logs in production (one object per line, easy to ship
    // and query); readable coloured logs in development.
    logger: new ConsoleLogger({ json: process.env.NODE_ENV === 'production' }),
  });
  configureApp(app);
  // Containers stop with SIGTERM: finish in-flight requests, close the pool.
  app.enableShutdownHooks();
  // Keep idle connections open longer than a load balancer's idle timeout
  // (commonly 60 s). Otherwise the proxy can reuse a socket Node has just
  // closed (default 5 s), and the client gets a sporadic 502.
  const server = app.getHttpServer() as import('node:http').Server;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  await app.listen(
    app
      .get<ConfigService<Env, true>>(ConfigService)
      .get('PORT', { infer: true }),
  );
}
await bootstrap();
