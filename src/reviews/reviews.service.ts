import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../common/decorators.js';
import { type Page, decodeCursor, toPage } from '../common/pagination.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RestaurantsService } from '../restaurants/restaurants.service.js';
import {
  type CreateReviewInput,
  type ListReviewsQuery,
  type RateInput,
  type UpdateReviewInput,
  reviewCursorSchema,
} from './reviews.schemas.js';

export interface ReviewView {
  id: string;
  restaurantId: string;
  rating: number;
  text: string | null;
  createdAt: Date;
  updatedAt: Date;
  author: { id: string; displayName: string };
}

const reviewSelect = {
  id: true,
  restaurantId: true,
  rating: true,
  text: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, profile: { select: { displayName: true } } } },
} satisfies Prisma.ReviewSelect;

type ReviewRow = Prisma.ReviewGetPayload<{ select: typeof reviewSelect }>;

function toView({ user, ...review }: ReviewRow): ReviewView {
  return {
    ...review,
    author: { id: user.id, displayName: user.profile?.displayName ?? '' },
  };
}

/**
 * Restaurant.ratingSum / ratingCount are a denormalised aggregate of this
 * table, so every write changes both in one transaction: either the review
 * and the aggregate change together, or neither does. Increments are atomic
 * in SQL (SET "ratingSum" = "ratingSum" + n), so concurrent reviews of the
 * same restaurant don't lose updates.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly restaurants: RestaurantsService,
  ) {}

  async create(
    user: AuthUser,
    restaurantId: string,
    input: CreateReviewInput,
  ): Promise<ReviewView> {
    try {
      const review = await this.prisma.$transaction(async (tx) => {
        const created = await tx.review.create({
          data: {
            userId: user.id,
            restaurantId,
            rating: input.rating,
            text: input.text ?? null,
          },
          select: reviewSelect,
        });
        // deletedAt: null makes a deactivated restaurant a 404 (P2025).
        await tx.restaurant.update({
          where: { id: restaurantId, deletedAt: null },
          data: {
            ratingSum: { increment: input.rating },
            ratingCount: { increment: 1 },
          },
        });
        await tx.interaction.create({
          data: {
            userId: user.id,
            restaurantId,
            type: 'REVIEW',
            context: { rating: input.rating },
          },
        });
        return created;
      });
      await this.restaurants.invalidate(restaurantId);
      return toView(review);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          throw new ConflictException(
            'You have already reviewed this restaurant; edit that review',
          );
        }
        if (error.code === 'P2003' || error.code === 'P2025') {
          throw new NotFoundException('Restaurant not found');
        }
      }
      throw error;
    }
  }

  /**
   * Optimistic concurrency: the update only applies if the rating is still
   * the one we read. If two edits race, one updates 0 rows and gets a 409
   * instead of corrupting ratingSum with a stale delta.
   */
  async update(
    user: AuthUser,
    reviewId: string,
    input: UpdateReviewInput,
  ): Promise<ReviewView> {
    const review = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.review.findUnique({ where: { id: reviewId } });
      if (!existing) throw new NotFoundException('Review not found');
      if (existing.userId !== user.id)
        throw new ForbiddenException('Not your review');

      const changed = await tx.review.updateMany({
        where: { id: reviewId, rating: existing.rating },
        data: {
          ...(input.rating !== undefined && { rating: input.rating }),
          ...(input.text !== undefined && { text: input.text }),
        },
      });
      if (changed.count !== 1)
        throw new ConflictException('Review was modified concurrently; retry');

      const delta = (input.rating ?? existing.rating) - existing.rating;
      if (delta !== 0) {
        await tx.restaurant.update({
          where: { id: existing.restaurantId },
          data: { ratingSum: { increment: delta } },
        });
      }
      return tx.review.findUniqueOrThrow({
        where: { id: reviewId },
        select: reviewSelect,
      });
    });
    await this.restaurants.invalidate(review.restaurantId);
    return toView(review);
  }

  /**
   * Submit a star rating without (re)writing the text: creates the user's review
   * with no text, or changes the rating of the existing one. Aggregate, review
   * and a RATING interaction (value = stars) change in one transaction.
   */
  async rate(
    user: AuthUser,
    restaurantId: string,
    input: RateInput,
  ): Promise<ReviewView> {
    try {
      const review = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.review.findUnique({
          where: { userId_restaurantId: { userId: user.id, restaurantId } },
        });
        if (!existing) {
          await tx.review.create({
            data: { userId: user.id, restaurantId, rating: input.rating },
          });
          await tx.restaurant.update({
            where: { id: restaurantId, deletedAt: null },
            data: {
              ratingSum: { increment: input.rating },
              ratingCount: { increment: 1 },
            },
          });
        } else if (existing.rating !== input.rating) {
          const changed = await tx.review.updateMany({
            where: { id: existing.id, rating: existing.rating },
            data: { rating: input.rating },
          });
          if (changed.count !== 1)
            throw new ConflictException(
              'Review was modified concurrently; retry',
            );
          await tx.restaurant.update({
            where: { id: restaurantId },
            data: { ratingSum: { increment: input.rating - existing.rating } },
          });
        }
        await tx.interaction.create({
          data: {
            userId: user.id,
            restaurantId,
            type: 'RATING',
            value: input.rating,
          },
        });
        return tx.review.findUniqueOrThrow({
          where: { userId_restaurantId: { userId: user.id, restaurantId } },
          select: reviewSelect,
        });
      });
      await this.restaurants.invalidate(restaurantId);
      return toView(review);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2003' || error.code === 'P2025')
      ) {
        throw new NotFoundException('Restaurant not found');
      }
      throw error;
    }
  }

  /** Owners delete their own reviews; admins can delete any (moderation). */
  async remove(user: AuthUser, reviewId: string): Promise<void> {
    const restaurantId = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.review.findUnique({ where: { id: reviewId } });
      if (!existing) throw new NotFoundException('Review not found');
      if (existing.userId !== user.id && user.role !== 'ADMIN') {
        throw new ForbiddenException('Not your review');
      }
      // deleteMany with the read rating: a concurrent edit makes this a no-op
      // rather than decrementing by the wrong amount.
      const deleted = await tx.review.deleteMany({
        where: { id: reviewId, rating: existing.rating },
      });
      if (deleted.count !== 1)
        throw new ConflictException('Review was modified concurrently; retry');
      await tx.restaurant.update({
        where: { id: existing.restaurantId },
        data: {
          ratingSum: { decrement: existing.rating },
          ratingCount: { decrement: 1 },
        },
      });
      return existing.restaurantId;
    });
    await this.restaurants.invalidate(restaurantId);
  }

  listForRestaurant(
    restaurantId: string,
    query: ListReviewsQuery,
  ): Promise<Page<ReviewView>> {
    return this.list({ restaurantId }, query);
  }

  listForUser(
    userId: string,
    query: ListReviewsQuery,
  ): Promise<Page<ReviewView>> {
    return this.list({ userId }, query);
  }

  /** Newest first; keyset on (createdAt, id). */
  private async list(
    where: Prisma.ReviewWhereInput,
    query: ListReviewsQuery,
  ): Promise<Page<ReviewView>> {
    const cursor = query.cursor
      ? decodeCursor(query.cursor, reviewCursorSchema)
      : undefined;
    const rows = await this.prisma.review.findMany({
      where: {
        ...where,
        ...(cursor && {
          createdAt: { lte: new Date(cursor.t) },
          OR: [
            { createdAt: { lt: new Date(cursor.t) } },
            { createdAt: new Date(cursor.t), id: { gt: cursor.id } },
          ],
        }),
      },
      select: reviewSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: query.limit + 1,
    });
    return toPage(rows.map(toView), query.limit, (last) => ({
      t: last.createdAt.toISOString(),
      id: last.id,
    }));
  }
}
