import { Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import {
  type Page,
  decodeCursor,
  pageQuerySchema,
  toPage,
} from '../common/pagination.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type RestaurantSummary,
  summaryInclude,
  toSummary,
} from '../restaurants/restaurant.view.js';

export const listSavedQuerySchema = pageQuerySchema;
export type ListSavedQuery = z.infer<typeof listSavedQuerySchema>;

const savedCursorSchema = z.object({ t: z.iso.datetime(), id: z.uuid() });

export interface SavedItem {
  savedAt: Date;
  restaurant: RestaurantSummary;
}

/** SavedRestaurant is the user <-> restaurant many-to-many with a payload. */
@Injectable()
export class SavedService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * PUT semantics: saving twice is a no-op, not an error. The SAVE interaction
   * is written only when the save is new, in the same transaction.
   */
  async save(userId: string, restaurantId: string): Promise<{ saved: true }> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const restaurant = await tx.restaurant.findFirst({
          where: { id: restaurantId, deletedAt: null },
          select: { id: true },
        });
        if (!restaurant) throw new NotFoundException('Restaurant not found');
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
      // Two concurrent first saves: the loser hits the primary key. Still saved.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        return { saved: true };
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

  /** Newest first; keyset on (createdAt desc, restaurantId). Deactivated places are hidden. */
  async list(userId: string, query: ListSavedQuery): Promise<Page<SavedItem>> {
    const cursor = query.cursor
      ? decodeCursor(query.cursor, savedCursorSchema)
      : undefined;
    const rows = await this.prisma.savedRestaurant.findMany({
      where: {
        userId,
        restaurant: { deletedAt: null },
        ...(cursor && {
          createdAt: { lte: new Date(cursor.t) },
          OR: [
            { createdAt: { lt: new Date(cursor.t) } },
            { createdAt: new Date(cursor.t), restaurantId: { gt: cursor.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { restaurantId: 'asc' }],
      take: query.limit + 1,
      include: { restaurant: { include: summaryInclude } },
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
}
