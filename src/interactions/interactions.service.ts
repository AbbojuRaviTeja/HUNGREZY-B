import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import {
  type EventRow,
  InteractionsRepository,
} from './interactions.repository.js';
import {
  type ClientEvent,
  MAX_CLOCK_SKEW_MS,
  MAX_EVENT_AGE_MS,
  type RecordInteractionsInput,
} from './interactions.schemas.js';

/** Weights for implicit feedback, sent to the ML service as confidence. */
export const INTERACTION_WEIGHTS = {
  IMPRESSION: 0,
  VIEW: 1,
  CLICK: 2,
  SAVE: 4,
  UNSAVE: -2,
  VISIT: 4,
  RATING: 0, // explicit: the ML side reads ratings, not this weight
  REVIEW: 5,
  DISMISS: -3,
  SHARE: 3,
} as const;

export interface IngestResult {
  received: number;
  inserted: number;
  duplicates: number;
}

@Injectable()
export class InteractionsService {
  constructor(private readonly repo: InteractionsRepository) {}

  /**
   * Validates timestamps against the server clock, checks that every requestId
   * is one of the user's own recommendation lists, then inserts idempotently.
   * The response says how many were new and how many were retries.
   */
  async record(
    userId: string,
    input: RecordInteractionsInput,
    now = new Date(),
  ): Promise<IngestResult> {
    const rows = input.events.map((event) => this.toRow(userId, event, now));
    const requestIds = [...new Set(rows.flatMap((r) => r.requestId ?? []))];
    const owned = await this.repo.ownedRequestIds(userId, requestIds);
    const foreign = requestIds.filter((id) => !owned.has(id));
    if (foreign.length > 0) {
      throw new BadRequestException({
        message: 'Unknown requestId',
        details: foreign.map((id) => ({
          path: 'events.requestId',
          message: id,
        })),
      });
    }
    try {
      const { inserted } = await this.repo.ingest(rows);
      return {
        received: rows.length,
        inserted,
        duplicates: rows.length - inserted,
      };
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

  toRow(userId: string, event: ClientEvent, now: Date): EventRow {
    const occurredAt = event.occurredAt ? new Date(event.occurredAt) : now;
    const age = now.getTime() - occurredAt.getTime();
    if (age > MAX_EVENT_AGE_MS || age < -MAX_CLOCK_SKEW_MS) {
      throw new BadRequestException({
        message: 'occurredAt is outside the accepted window',
        details: [
          {
            path: 'events.occurredAt',
            message: 'must be within the last 7 days and not in the future',
          },
        ],
      });
    }
    return {
      userId,
      restaurantId: event.restaurantId,
      type: event.type,
      clientEventId: event.clientEventId,
      occurredAt,
      ...(event.surface && { surface: event.surface }),
      ...(event.requestId && { requestId: event.requestId }),
      ...(event.position && { position: event.position }),
    };
  }

  recent(userId: string, take = 200) {
    return this.repo.recent(userId, take);
  }

  excludedRestaurantIds(userId: string): Promise<string[]> {
    return this.repo.excludedRestaurantIds(userId);
  }
}
