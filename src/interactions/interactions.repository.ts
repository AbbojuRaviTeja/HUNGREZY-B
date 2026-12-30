import { Injectable } from '@nestjs/common';
import type {
  InteractionType,
  Prisma,
  Surface,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface EventRow {
  userId: string;
  restaurantId: string;
  type: InteractionType;
  clientEventId: string;
  occurredAt: Date;
  surface?: Surface;
  requestId?: string;
  position?: number;
}

@Injectable()
export class InteractionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Which of these request ids belong to this user (others must not be linked). */
  async ownedRequestIds(
    userId: string,
    ids: readonly string[],
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.recommendationRequest.findMany({
      where: { id: { in: [...ids] }, userId },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /**
   * Idempotent batch insert. ON CONFLICT ("userId", "clientEventId") DO NOTHING
   * makes a retried batch a no-op, and the same transaction marks served
   * recommendation items as exposed when an IMPRESSION reports them: either
   * both happen or neither does.
   */
  async ingest(events: readonly EventRow[]): Promise<{ inserted: number }> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.interaction.createMany({
        data: [...events],
        skipDuplicates: true,
      });
      for (const e of events) {
        if (e.type !== 'IMPRESSION' || !e.requestId) continue;
        // exposedAt: null in the filter keeps the first exposure time.
        await tx.recommendationImpression.updateMany({
          where: {
            requestId: e.requestId,
            restaurantId: e.restaurantId,
            exposedAt: null,
          },
          data: { exposedAt: e.occurredAt },
        });
      }
      return { inserted: count };
    });
  }

  /** The user's most recent signals, newest first: input for the ML profile. */
  recent(userId: string, take = 200) {
    return this.prisma.interaction.findMany({
      where: { userId, type: { notIn: ['IMPRESSION', 'SHARE', 'RATING'] } },
      orderBy: { occurredAt: 'desc' },
      take,
      select: {
        type: true,
        occurredAt: true,
        restaurant: { select: { id: true, yelpBusinessId: true } },
      },
    });
  }

  /** Restaurants the user rejected or reviewed: never recommended again. */
  async excludedRestaurantIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.interaction.findMany({
      where: { userId, type: { in: ['DISMISS', 'REVIEW'] } },
      select: { restaurantId: true },
      distinct: ['restaurantId'],
    });
    return rows.map((row) => row.restaurantId);
  }

  /** A server-side event (no clientEventId), optionally inside a transaction. */
  record(
    data: Prisma.InteractionUncheckedCreateInput,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    return tx.interaction.create({ data });
  }
}
