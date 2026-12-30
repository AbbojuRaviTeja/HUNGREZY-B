/** Cache keys shared between modules, so writers can invalidate what readers cache. */
export const restaurantCacheKey = (id: string) => `restaurant:${id}`;
export const taxonomyListKey = (kind: 'category' | 'cuisine') =>
  `taxonomy:${kind}`;
export const TAXONOMY_LIST_KEYS = [
  taxonomyListKey('category'),
  taxonomyListKey('cuisine'),
];
