import KeyvRedis from '@keyv/redis';
import { Keyv } from 'keyv';
import { CacheModule, type CacheModuleOptions } from '@nestjs/cache-manager';
import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';

/**
 * Response cache for read-heavy data that is the same for everyone and changes
 * rarely (the cuisine/category lists, restaurant details, ML "similar" lists).
 * Redis when REDIS_URL is set, so every API instance shares one cache and
 * invalidation reaches all of them; process memory otherwise (development,
 * tests, a single instance). Personalised feeds are deliberately NOT cached:
 * they depend on the user's latest interactions.
 */
@Module({
  imports: [
    CacheModule.registerAsync({
      isGlobal: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): CacheModuleOptions => {
        const url = config.get('REDIS_URL', { infer: true });
        const ttl = config.get('CACHE_TTL_SECONDS', { infer: true }) * 1000;
        if (!url) return { ttl };
        new Logger('Cache').log('Using Redis for the response cache');
        const store = new KeyvRedis(url);
        return { ttl, stores: [new Keyv({ store, namespace: 'hungrezy' })] };
      },
    }),
  ],
})
export class AppCacheModule {}
