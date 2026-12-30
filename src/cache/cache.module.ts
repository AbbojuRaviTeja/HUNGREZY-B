import KeyvRedis from '@keyv/redis';
import { Keyv } from 'keyv';
import { CacheModule, type CacheModuleOptions } from '@nestjs/cache-manager';
import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { AppCache } from './app-cache.service.js';

/**
 * Redis when REDIS_URL is set, so every API instance shares one cache and
 * invalidation reaches all of them; process memory otherwise (development,
 * tests, a single instance). Code uses AppCache, never the store directly:
 * it adds key versioning, generations and fail-open behaviour.
 *
 * What is cached (docs/api.md, "Caching"): restaurant details, the cuisine and
 * category lists, popularity rankings, ML "similar" lists and each user's ML
 * ranking. Business filters (open, deactivated, dismissed, distance) are
 * re-applied to fresh rows on every request, whatever came from the cache.
 */
@Global()
@Module({
  imports: [
    CacheModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): CacheModuleOptions => {
        const url = config.get('REDIS_URL', { infer: true });
        const ttl = config.get('CACHE_TTL_SECONDS', { infer: true }) * 1000;
        if (!url) return { ttl };
        const logger = new Logger('Cache');
        logger.log('Using Redis for the response cache');
        const store = new KeyvRedis(url, {
          // Give up quickly instead of queueing commands while Redis is down;
          // AppCache treats the failure as a miss.
          throwOnConnectError: false,
          throwOnErrors: true,
          connectionTimeout: 1000,
        });
        const keyv = new Keyv({ store, namespace: 'hungrezy' });
        // Without listeners an 'error' event would crash the process.
        const onError = (error: unknown) =>
          logger.debug(
            `redis: ${error instanceof Error ? error.message : String(error)}`,
          );
        store.on('error', onError);
        keyv.on('error', onError);
        return { ttl, stores: [keyv] };
      },
    }),
  ],
  providers: [AppCache],
  exports: [AppCache],
})
export class AppCacheModule {}
