import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';
import { type Page, decodeCursor, toPage } from '../common/pagination.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type RestaurantSummary,
  toSummary,
} from '../restaurants/restaurants.service.js';
import type {
  ListSavedQuery,
  RecordInteractionsInput,
} from './interactions.schemas.js';

/** Weights for implicit feedback, sent to the ML service as confidence. */
export const INTERACTION_WEIGHTS = {
  IMPRESSION: 0,
  VIEW: 1,
  CLICK: 2,
  SAVE: 4,
  UNSAVE: -2,
  DISMISS: -3,
  REVIEW: 5,
} as const;

const savedCursorSchema = z.object({ t: z.iso.datetime(), id: z.uuid() });

export interface SavedItem {
  savedAt: Date;
  restaurant: RestaurantSummary;
}

@Injectable()
export class InteractionsService {
  constructor(private readonly prisma: PrismaService) {}

  async record(
    userId: string,
    input: RecordInteractionsInput,
  ): Promise<{ recorded: number }> {
    try {
      const result = await this.prisma.interaction.createMany({
        data: input.events.map((event) => ({
          userId,
          restaurantId: event.restaurantId,
          type: event.type,
          ...(event.context && { context: event.context }),
        })),
      });
      return { recorded: result.count };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new BadRequestException('One or more restaurantIds do not exist');
      }
      throw error;
    }
  }

  /** The user's most recent signals, newest first: input for the ML profile. */
  recent(userId: string, take = 200) {
    return this.prisma.interaction.findMany({
      where: { userId, type: { not: 'IMPRESSION' } },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        type: true,
        createdAt: true,
        restaurant: { select: { id: true, yelpBusinessId: true } },
      },
    });
  }

  /**
   * PUT semantics: saving twice is a no-op, not an error. The SAVE
   * interaction is written only when the save is new, in the same transaction.
   */
  async save(userId: string, restaurantId: string): Promise<{ saved: true }> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const existing = await tx.savedRestaurant.findUnique({
          where: { userId_restaurantId: { userId, restaurantId } },
        });
        if (existing) return;
        await tx.savedRestaurant.create({ data: { userId, restaurantId } });
        await tx.interaction.create({
          data: { userId, restaurantId, type: 'SAVE' },
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2003')
          throw new NotFoundException('Restaurant not found');
        if (error.code === 'P2002') return { saved: true }; // concurrent duplicate save
      }
      throw error;
    }
    return { saved: true };
  }

  async unsave(userId: string, restaurantId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.savedRestaurant.deleteMany({
        where: { userId, restaurantId },
      });
      if (removed.count > 0) {
        await tx.interaction.create({
          data: { userId, restaurantId, type: 'UNSAVE' },
        });
      }
    });
  }

  async listSaved(
    userId: string,
    query: ListSavedQuery,
  ): Promise<Page<SavedItem>> {
    const cursor = query.cursor
      ? decodeCursor(query.cursor, savedCursorSchema)
      : undefined;
    const rows = await this.prisma.savedRestaurant.findMany({
      where: {
        userId,
        ...(cursor && {
          OR: [
            { createdAt: { lt: new Date(cursor.t) } },
            { createdAt: new Date(cursor.t), restaurantId: { gt: cursor.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { restaurantId: 'asc' }],
      take: query.limit + 1,
      include: { restaurant: true },
    });
    const items = rows.map((row) => ({
      savedAt: row.createdAt,
      restaurant: toSummary(row.restaurant),
    }));
    return toPage(items, query.limit, (last) => ({
      t: last.savedAt.toISOString(),
      id: last.restaurant.id,
    }));
  }

  /** Restaurant ids the user has explicitly rejected or reviewed: never re-recommend. */
  async excludedRestaurantIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.interaction.findMany({
      where: { userId, type: { in: ['DISMISS', 'REVIEW'] } },
      select: { restaurantId: true },
      distinct: ['restaurantId'],
    });
    return rows.map((row) => row.restaurantId);
  }
}
