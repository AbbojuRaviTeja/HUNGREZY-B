import { Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import {
  type Page,
  decodeCursor,
  idCursorSchema,
  toPage,
} from '../common/pagination.js';
import type { Prisma, Restaurant } from '../generated/prisma/client.js';
import { nearbyRestaurants } from '../generated/prisma/sql.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type RatingSummary, summarizeRating } from './rating.js';
import type {
  CreateRestaurantInput,
  ListRestaurantsQuery,
  UpdateRestaurantInput,
} from './restaurants.schemas.js';

export interface RestaurantSummary {
  id: string;
  yelpBusinessId: string | null;
  name: string;
  address: string | null;
  city: string;
  state: string;
  latitude: number;
  longitude: number;
  categories: string[];
  priceLevel: number | null;
  isOpen: boolean;
  rating: RatingSummary;
  distanceMeters?: number;
}

export interface RestaurantDetails extends RestaurantSummary {
  postalCode: string | null;
  attributes: Prisma.JsonValue;
  hours: Prisma.JsonValue;
}

const nearCursorSchema = z.object({ d: z.number(), id: z.uuid() });

type SummaryRow = Pick<
  Restaurant,
  | 'id'
  | 'yelpBusinessId'
  | 'name'
  | 'address'
  | 'city'
  | 'state'
  | 'latitude'
  | 'longitude'
  | 'categories'
  | 'priceLevel'
  | 'isOpen'
  | 'yelpStars'
  | 'yelpReviewCount'
  | 'ratingSum'
  | 'ratingCount'
>;

export function toSummary(row: SummaryRow): RestaurantSummary {
  return {
    id: row.id,
    yelpBusinessId: row.yelpBusinessId,
    name: row.name,
    address: row.address,
    city: row.city,
    state: row.state,
    latitude: row.latitude,
    longitude: row.longitude,
    categories: row.categories,
    priceLevel: row.priceLevel,
    isOpen: row.isOpen,
    rating: summarizeRating(row),
  };
}

const summarySelect = {
  id: true,
  yelpBusinessId: true,
  name: true,
  address: true,
  city: true,
  state: true,
  latitude: true,
  longitude: true,
  categories: true,
  priceLevel: true,
  isOpen: true,
  yelpStars: true,
  yelpReviewCount: true,
  ratingSum: true,
  ratingCount: true,
} satisfies Prisma.RestaurantSelect;

@Injectable()
export class RestaurantsService {
  constructor(private readonly prisma: PrismaService) {}

  list(query: ListRestaurantsQuery): Promise<Page<RestaurantSummary>> {
    return query.lat !== undefined && query.lng !== undefined
      ? this.listNearby(query, query.lat, query.lng)
      : this.listByPopularity(query);
  }

  /**
   * Browse/text-search mode, most-reviewed first. Prisma's cursor seeks to the
   * cursor row and continues in (yelpReviewCount desc, id) order; id breaks
   * ties so the order is total and no row is skipped or repeated.
   * minRating here filters on Yelp stars, the only rating Prisma can filter on
   * without SQL; near-me mode uses the combined rating.
   */
  private async listByPopularity(
    query: ListRestaurantsQuery,
  ): Promise<Page<RestaurantSummary>> {
    const where: Prisma.RestaurantWhereInput = {
      ...(query.q && { name: { contains: query.q, mode: 'insensitive' } }),
      ...(query.city && { city: { equals: query.city, mode: 'insensitive' } }),
      ...(query.category && { categories: { has: query.category } }),
      ...(query.priceLevel && { priceLevel: query.priceLevel }),
      ...(query.minRating !== undefined && {
        yelpStars: { gte: query.minRating },
      }),
    };
    const cursor = query.cursor
      ? decodeCursor(query.cursor, idCursorSchema)
      : undefined;

    const rows = await this.prisma.restaurant.findMany({
      where,
      select: summarySelect,
      orderBy: [{ yelpReviewCount: 'desc' }, { id: 'asc' }],
      take: query.limit + 1,
      ...(cursor && { cursor: { id: cursor.id }, skip: 1 }),
    });
    return toPage(rows.map(toSummary), query.limit, (last) => ({
      id: last.id,
    }));
  }

  /** Near-me mode: PostGIS radius search, nearest first (TypedSQL). */
  private async listNearby(
    query: ListRestaurantsQuery,
    lat: number,
    lng: number,
  ): Promise<Page<RestaurantSummary>> {
    const cursor = query.cursor
      ? decodeCursor(query.cursor, nearCursorSchema)
      : undefined;
    const rows = await this.prisma.$queryRawTyped(
      nearbyRestaurants(
        lat,
        lng,
        query.radiusKm * 1000,
        query.category ?? null,
        query.priceLevel ?? null,
        query.minRating ?? null,
        cursor?.d ?? null,
        cursor?.id ?? null,
        query.limit + 1,
      ),
    );
    const items = rows.map((row) => ({
      ...toSummary({
        id: row.id,
        yelpBusinessId: row.yelpBusinessId,
        name: row.name,
        address: row.address,
        city: row.city,
        state: row.state,
        latitude: row.latitude,
        longitude: row.longitude,
        categories: row.categories ?? [],
        priceLevel: row.priceLevel,
        isOpen: row.isOpen,
        yelpStars: row.yelpStars,
        yelpReviewCount: row.yelpReviewCount,
        ratingSum: row.ratingSum,
        ratingCount: row.ratingCount,
      }),
      distanceMeters: Math.round(row.distanceMeters ?? 0),
      // Keep the exact distance for the cursor; the rounded one is for display.
      exactDistance: row.distanceMeters ?? 0,
    }));
    const page = toPage(items, query.limit, (last) => ({
      d: last.exactDistance,
      id: last.id,
    }));
    return {
      nextCursor: page.nextCursor,
      items: page.items.map(({ exactDistance: _exact, ...item }) => item),
    };
  }

  async getById(id: string): Promise<RestaurantDetails> {
    const row = await this.prisma.restaurant.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Restaurant not found');
    return {
      ...toSummary(row),
      postalCode: row.postalCode,
      attributes: row.attributes,
      hours: row.hours,
    };
  }

  async create(input: CreateRestaurantInput): Promise<RestaurantDetails> {
    const row = await this.prisma.restaurant.create({
      data: {
        ...input,
        attributes: input.attributes as Prisma.InputJsonValue | undefined,
      },
    });
    return this.getById(row.id);
  }

  async update(
    id: string,
    input: UpdateRestaurantInput,
  ): Promise<RestaurantDetails> {
    await this.prisma.restaurant.update({
      where: { id },
      data: {
        ...input,
        attributes: input.attributes as Prisma.InputJsonValue | undefined,
      },
    });
    return this.getById(id);
  }
}
