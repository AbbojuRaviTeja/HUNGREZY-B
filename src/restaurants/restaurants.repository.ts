import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { type Page, decodeCursor, toPage } from '../common/pagination.js';
import type { Prisma } from '../generated/prisma/client.js';
import { nearbyRestaurants } from '../generated/prisma/sql.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type RestaurantSummary,
  type SummaryRow,
  summaryInclude,
  toSummary,
} from './restaurant.view.js';
import type {
  CreateRestaurantInput,
  ListRestaurantsQuery,
  UpdateRestaurantInput,
} from './restaurants.schemas.js';
import { setRestaurantTaxonomy } from './taxonomy.js';

const nearCursorSchema = z.object({ d: z.number(), id: z.uuid() });

type BrowseSort = Exclude<ListRestaurantsQuery['sort'], 'distance' | undefined>;

/**
 * Keyset pagination for browse. Every sort is (column, id) with id as the
 * tie-breaker, and the cursor carries the last row's column value and id. The
 * next page is "rows after that pair": for a descending column that is
 * (col < v) OR (col = v AND id > id), which the matching (col DESC, id) index
 * answers by seeking, so page 500 costs what page 1 does.
 *
 * Prisma's own `cursor` option is not used: in Prisma 7 it re-reads and sorts
 * every row after the cursor and applies `take` in memory (docs/database.md).
 */
const SORT_COLUMN = {
  popular: { column: 'yelpReviewCount', dir: 'desc' },
  // Only rated restaurants are listed under this sort (see browse), so the
  // order is exactly the (ratingAvg DESC, id) index and no NULL reaches the
  // comparison.
  rating: { column: 'ratingAvg', dir: 'desc' },
  name: { column: 'name', dir: 'asc' },
  newest: { column: 'createdAt', dir: 'desc' },
} as const satisfies Record<
  BrowseSort,
  { column: keyof SummaryRow; dir: 'asc' | 'desc' }
>;

const browseCursorSchema = z.discriminatedUnion('s', [
  z.object({ s: z.literal('popular'), v: z.number().int(), id: z.uuid() }),
  z.object({ s: z.literal('rating'), v: z.number(), id: z.uuid() }),
  z.object({ s: z.literal('name'), v: z.string(), id: z.uuid() }),
  z.object({ s: z.literal('newest'), v: z.iso.datetime(), id: z.uuid() }),
]);
type BrowseCursor = z.infer<typeof browseCursorSchema>;

function cursorOf(sort: BrowseSort, row: SummaryRow): BrowseCursor {
  switch (sort) {
    case 'popular':
      return { s: sort, v: row.yelpReviewCount, id: row.id };
    case 'rating':
      return { s: sort, v: row.ratingAvg ?? 0, id: row.id };
    case 'name':
      return { s: sort, v: row.name, id: row.id };
    case 'newest':
      return { s: sort, v: row.createdAt.toISOString(), id: row.id };
  }
}

/** WHERE for "after this cursor" in the sort's order. */
export function seekAfter(cursor: BrowseCursor): Prisma.RestaurantWhereInput {
  const { column, dir } = SORT_COLUMN[cursor.s];
  const value = cursor.s === 'newest' ? new Date(cursor.v) : cursor.v;
  const beyond = dir === 'desc' ? { lt: value } : { gt: value };
  // The first term is implied by the OR, but it is the part the index can
  // seek to; the OR alone would make Postgres scan from the top and filter.
  const bound = dir === 'desc' ? { lte: value } : { gte: value };
  return {
    [column]: bound,
    OR: [{ [column]: beyond }, { [column]: value, id: { gt: cursor.id } }],
  } as Prisma.RestaurantWhereInput;
}

/** All Restaurant reads and writes; the service adds caching and HTTP errors. */
@Injectable()
export class RestaurantsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(
    id: string,
    { withDeleted = false } = {},
  ): Promise<SummaryRow | null> {
    return this.prisma.restaurant.findFirst({
      where: { id, ...(withDeleted ? {} : { deletedAt: null }) },
      include: summaryInclude,
    });
  }

  /** Rows for the given ids in one query, returned in the order of `ids`. */
  async findManyOrdered(ids: readonly string[]): Promise<SummaryRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.restaurant.findMany({
      where: { id: { in: [...ids] }, deletedAt: null },
      include: summaryInclude,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /** yelpBusinessId -> id for active restaurants (the ML models speak Yelp ids). */
  async idsByYelpId(yelpIds: readonly string[]): Promise<Map<string, string>> {
    if (yelpIds.length === 0) return new Map();
    const rows = await this.prisma.restaurant.findMany({
      where: { yelpBusinessId: { in: [...yelpIds] }, deletedAt: null },
      select: { id: true, yelpBusinessId: true },
    });
    return new Map(rows.map((row) => [row.yelpBusinessId as string, row.id]));
  }

  browseWhere(query: ListRestaurantsQuery): Prisma.RestaurantWhereInput {
    return {
      deletedAt: null,
      // ILIKE '%q%': served by the pg_trgm GIN index on name.
      ...(query.q && { name: { contains: query.q, mode: 'insensitive' } }),
      ...(query.city && { city: { equals: query.city, mode: 'insensitive' } }),
      ...(query.cuisine && {
        cuisines: { some: { cuisine: { slug: query.cuisine } } },
      }),
      ...(query.category && {
        categories: { some: { category: { slug: query.category } } },
      }),
      ...((query.minPrice !== undefined || query.maxPrice !== undefined) && {
        priceLevel: {
          ...(query.minPrice !== undefined && { gte: query.minPrice }),
          ...(query.maxPrice !== undefined && { lte: query.maxPrice }),
        },
      }),
      ...(query.minRating !== undefined && {
        ratingAvg: { gte: query.minRating },
      }),
    };
  }

  async browse(query: ListRestaurantsQuery): Promise<Page<RestaurantSummary>> {
    const sort: BrowseSort =
      query.sort && query.sort !== 'distance' ? query.sort : 'popular';
    const cursor = query.cursor
      ? decodeCursor(query.cursor, browseCursorSchema)
      : undefined;
    if (cursor && cursor.s !== sort) {
      throw new BadRequestException('Cursor belongs to a different sort');
    }
    const where = this.browseWhere(query);
    if (sort === 'rating' && where.ratingAvg === undefined) {
      where.ratingAvg = { not: null };
    }
    const { column, dir } = SORT_COLUMN[sort];
    const rows = await this.prisma.restaurant.findMany({
      where: cursor ? { AND: [where, seekAfter(cursor)] } : where,
      include: summaryInclude,
      orderBy: [{ [column]: dir }, { id: 'asc' }],
      take: query.limit + 1,
    });
    const page = toPage(rows, query.limit, (last) => cursorOf(sort, last));
    return { items: page.items.map(toSummary), nextCursor: page.nextCursor };
  }

  /** Near-me: PostGIS ST_DWithin + ST_Distance (prisma/sql/nearbyRestaurants.sql). */
  async nearby(
    query: ListRestaurantsQuery & { lat: number; lng: number },
  ): Promise<Page<RestaurantSummary>> {
    const cursor = query.cursor
      ? decodeCursor(query.cursor, nearCursorSchema)
      : undefined;
    const hits = await this.prisma.$queryRawTyped(
      nearbyRestaurants(
        query.lat,
        query.lng,
        query.radiusKm * 1000,
        query.cuisine ?? null,
        query.category ?? null,
        query.minPrice ?? null,
        query.maxPrice ?? null,
        query.minRating ?? null,
        cursor?.d ?? null,
        cursor?.id ?? null,
        query.limit + 1,
      ),
    );
    const rows = await this.findManyOrdered(hits.map((hit) => hit.id));
    const distance = new Map(
      hits.map((hit) => [hit.id, hit.distanceMeters ?? 0]),
    );
    const items = rows.map((row) => ({
      summary: {
        ...toSummary(row),
        distanceMeters: Math.round(distance.get(row.id) ?? 0),
      },
      // The exact distance goes in the cursor; the rounded one is for display.
      exact: distance.get(row.id) ?? 0,
    }));
    const page = toPage(items, query.limit, (last) => ({
      d: last.exact,
      id: last.summary.id,
    }));
    return {
      nextCursor: page.nextCursor,
      items: page.items.map((i) => i.summary),
    };
  }

  /** Restaurant and its taxonomy in one transaction: all or nothing. */
  create(input: CreateRestaurantInput): Promise<string> {
    const { categories, cuisines, attributes, hours, ...data } = input;
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.restaurant.create({
        data: {
          ...data,
          attributes: attributes as Prisma.InputJsonValue | undefined,
          hours: hours as Prisma.InputJsonValue | undefined,
        },
      });
      await setRestaurantTaxonomy(tx, row.id, { categories, cuisines });
      return row.id;
    });
  }

  async update(id: string, input: UpdateRestaurantInput): Promise<void> {
    const { categories, cuisines, attributes, hours, ...data } = input;
    await this.prisma.$transaction(async (tx) => {
      await tx.restaurant.update({
        where: { id, deletedAt: null },
        data: {
          ...data,
          ...(attributes !== undefined && {
            attributes: attributes as Prisma.InputJsonValue,
          }),
          ...(hours !== undefined && { hours: hours as Prisma.InputJsonValue }),
        },
      });
      await setRestaurantTaxonomy(tx, id, { categories, cuisines });
    });
  }

  /** Soft delete: returns false when there was no active row. */
  async softDelete(id: string): Promise<boolean> {
    const { count } = await this.prisma.restaurant.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return count === 1;
  }

  async restore(id: string): Promise<boolean> {
    const { count } = await this.prisma.restaurant.updateMany({
      where: { id, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
    return count === 1;
  }
}
