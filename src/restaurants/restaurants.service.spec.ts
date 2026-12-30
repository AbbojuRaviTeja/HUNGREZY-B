import type { Cache } from '@nestjs/cache-manager';
import { NotFoundException } from '@nestjs/common';
import type { RestaurantsRepository } from './restaurants.repository.js';
import {
  RestaurantsService,
  restaurantCacheKey,
} from './restaurants.service.js';

const row = {
  id: 'r1',
  yelpBusinessId: null,
  name: 'Pie',
  address: null,
  city: 'Philadelphia',
  state: 'PA',
  postalCode: null,
  latitude: 39.95,
  longitude: -75.16,
  location: null,
  priceLevel: 2,
  attributes: null,
  hours: null,
  isOpen: true,
  yelpStars: null,
  yelpReviewCount: 0,
  ratingSum: 9,
  ratingCount: 2,
  ratingAvg: 4.5,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  categories: [{ category: { name: 'Restaurants' } }],
  cuisines: [{ cuisine: { name: 'Pizza' } }],
};

function setup() {
  const store = new Map<string, unknown>();
  const cache = {
    get: vi.fn(async (k: string) => store.get(k)),
    set: vi.fn(async (k: string, v: unknown) => void store.set(k, v)),
    del: vi.fn(async (k: string) => store.delete(k)),
    mdel: vi.fn(async (keys: string[]) => {
      for (const k of keys) store.delete(k);
      return true;
    }),
  };
  const repo = {
    findById: vi.fn().mockResolvedValue(row),
    update: vi.fn(),
    softDelete: vi.fn().mockResolvedValue(true),
    restore: vi.fn().mockResolvedValue(false),
  };
  const service = new RestaurantsService(
    repo as unknown as RestaurantsRepository,
    cache as unknown as Cache,
  );
  return { service, repo, cache, store };
}

describe('RestaurantsService', () => {
  it('serves details from the cache after the first read', async () => {
    const { service, repo } = setup();
    const first = await service.getById('r1');
    const second = await service.getById('r1');
    expect(second).toEqual(first);
    expect(repo.findById).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ cuisines: ['Pizza'], deleted: false });
  });

  it('invalidates the cached details on update and on deactivation', async () => {
    const { service, store } = setup();
    await service.getById('r1');
    await service.deactivate('r1');
    expect(store.has(restaurantCacheKey('r1'))).toBe(false);
    await service.getById('r1');
    await service.update('r1', { name: 'Pie 2' });
    expect(store.has(restaurantCacheKey('r1'))).toBe(true); // re-read after the write
  });

  it('clears the cuisine and category lists on catalog writes only', async () => {
    const { service, cache, store } = setup();
    store.set('taxonomy:cuisine', []);
    await service.invalidate('r1'); // a review changed
    expect(store.has('taxonomy:cuisine')).toBe(true);
    await service.deactivate('r1');
    expect(store.has('taxonomy:cuisine')).toBe(false);
    expect(cache.mdel).toHaveBeenCalledWith([
      'restaurant:r1',
      'taxonomy:category',
      'taxonomy:cuisine',
    ]);
  });

  it('404s when there is nothing to deactivate or restore', async () => {
    const { service, repo } = setup();
    repo.softDelete.mockResolvedValue(false);
    await expect(service.deactivate('r1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.restore('r1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
