import { CACHE_SCHEMA_VERSION } from './app-cache.service.js';

/**
 * Cache keys shared between modules, so writers can invalidate what readers
 * cache. Every key starts with the cache schema version.
 */
export const restaurantCacheKey = (id: string) =>
  `${CACHE_SCHEMA_VERSION}:restaurant:${id}`;
export const taxonomyListKey = (kind: 'category' | 'cuisine') =>
  `${CACHE_SCHEMA_VERSION}:taxonomy:${kind}`;
export const TAXONOMY_LIST_KEYS = [
  taxonomyListKey('category'),
  taxonomyListKey('cuisine'),
];

/** Generation scopes (AppCache.bump). */
export const userRecScope = (userId: string) => `recs:user:${userId}`;
export const ALL_RECS_SCOPE = 'recs:all';
export const CATALOG_SCOPE = 'catalog';
