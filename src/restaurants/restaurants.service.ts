import { Injectable, NotFoundException } from '@nestjs/common';
import { AppCache } from '../cache/app-cache.service.js';
import {
  CATALOG_SCOPE,
  TAXONOMY_LIST_KEYS,
  restaurantCacheKey,
} from '../cache/cache-keys.js';
import type { Page } from '../common/pagination.js';
import {
  type RestaurantDetails,
  type RestaurantSummary,
  toDetails,
} from './restaurant.view.js';
import { RestaurantsRepository } from './restaurants.repository.js';
import type {
  CreateRestaurantInput,
  ListRestaurantsQuery,
  UpdateRestaurantInput,
} from './restaurants.schemas.js';

export type {
  RestaurantDetails,
  RestaurantSummary,
} from './restaurant.view.js';
export { toSummary } from './restaurant.view.js';

export { restaurantCacheKey } from '../cache/cache-keys.js';

@Injectable()
export class RestaurantsService {
  constructor(
    private readonly repo: RestaurantsRepository,
    private readonly cache: AppCache,
  ) {}

  list(query: ListRestaurantsQuery): Promise<Page<RestaurantSummary>> {
    return query.lat !== undefined && query.lng !== undefined
      ? this.repo.nearby({ ...query, lat: query.lat, lng: query.lng })
      : this.repo.browse(query);
  }

  /**
   * Restaurant pages are the most-read data and change rarely, so details are
   * cached (cache-aside, CACHE_TTL_SECONDS). Every write path below, and review
   * writes, call invalidate(), so a change is visible on the next read.
   */
  async getById(id: string): Promise<RestaurantDetails> {
    const key = restaurantCacheKey(id);
    const cached = await this.cache.get<RestaurantDetails>(key);
    if (cached) return cached;
    const row = await this.repo.findById(id);
    if (!row) throw new NotFoundException('Restaurant not found');
    const details = toDetails(row);
    await this.cache.set(key, details);
    return details;
  }

  async create(input: CreateRestaurantInput): Promise<RestaurantDetails> {
    const id = await this.repo.create(input);
    await this.cache.del(...TAXONOMY_LIST_KEYS); // restaurant counts changed
    await this.cache.bump(CATALOG_SCOPE); // cached popularity rankings
    return this.getById(id);
  }

  async update(
    id: string,
    input: UpdateRestaurantInput,
  ): Promise<RestaurantDetails> {
    await this.repo.update(id, input);
    await this.catalogChanged(id);
    return this.getById(id);
  }

  /** Deactivates (soft delete): history that references it stays intact. */
  async deactivate(id: string): Promise<void> {
    if (!(await this.repo.softDelete(id)))
      throw new NotFoundException('Restaurant not found');
    await this.catalogChanged(id);
  }

  async restore(id: string): Promise<RestaurantDetails> {
    if (!(await this.repo.restore(id)))
      throw new NotFoundException('No deactivated restaurant with this id');
    await this.catalogChanged(id);
    return this.getById(id);
  }

  /** Drops the cached details (reviews and ratings call this too). */
  async invalidate(id: string): Promise<void> {
    await this.cache.del(restaurantCacheKey(id));
  }

  /** Catalog writes also change the restaurant counts on the cuisine/category lists. */
  private async catalogChanged(id: string): Promise<void> {
    await this.cache.del(restaurantCacheKey(id), ...TAXONOMY_LIST_KEYS);
    // Popularity rankings may now include a closed or deactivated place.
    await this.cache.bump(CATALOG_SCOPE);
  }
}
