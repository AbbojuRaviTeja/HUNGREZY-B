import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../common/decorators.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { RestaurantsService } from '../restaurants/restaurants.service.js';
import { ReviewsService } from './reviews.service.js';

const author: AuthUser = { id: 'u1', email: 'a@b.test', role: 'USER' };
const other: AuthUser = { id: 'u2', email: 'c@d.test', role: 'USER' };
const admin: AuthUser = { id: 'u3', email: 'e@f.test', role: 'ADMIN' };

const existing = {
  id: 'r1',
  userId: 'u1',
  restaurantId: 'rest1',
  rating: 3,
  text: null,
};

function setup() {
  const tx = {
    review: {
      create: vi.fn(),
      findUnique: vi.fn().mockResolvedValue(existing),
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        ...existing,
        createdAt: new Date(),
        updatedAt: new Date(),
        user: { id: 'u1', profile: { displayName: 'A' } },
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    restaurant: { update: vi.fn() },
    interaction: { create: vi.fn() },
  };
  // $transaction(fn) runs fn against the same mocks, as one unit.
  const prisma = {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const restaurants = { invalidate: vi.fn() };
  return {
    service: new ReviewsService(
      prisma as unknown as PrismaService,
      restaurants as unknown as RestaurantsService,
    ),
    tx,
    restaurants,
  };
}

describe('ReviewsService', () => {
  it('create adds the rating to the aggregate and logs a REVIEW interaction', async () => {
    const { service, tx, restaurants } = setup();
    tx.review.create.mockResolvedValue({
      ...existing,
      rating: 4,
      user: { id: 'u1', profile: { displayName: 'A' } },
    });

    const view = await service.create(author, 'rest1', { rating: 4 });
    expect(view.author).toEqual({ id: 'u1', displayName: 'A' });
    expect(restaurants.invalidate).toHaveBeenCalledWith('rest1');

    expect(tx.restaurant.update).toHaveBeenCalledWith({
      where: { id: 'rest1', deletedAt: null },
      data: { ratingSum: { increment: 4 }, ratingCount: { increment: 1 } },
    });
    expect(tx.interaction.create.mock.calls[0][0].data.type).toBe('REVIEW');
  });

  it('create maps a second review of the same restaurant to 409', async () => {
    const { service, tx } = setup();
    tx.review.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(
      service.create(author, 'rest1', { rating: 4 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('update applies only the rating delta (3 -> 5 adds 2)', async () => {
    const { service, tx } = setup();
    await service.update(author, 'r1', { rating: 5 });
    expect(tx.review.updateMany.mock.calls[0][0].where).toEqual({
      id: 'r1',
      rating: 3,
    });
    expect(tx.restaurant.update).toHaveBeenCalledWith({
      where: { id: 'rest1' },
      data: { ratingSum: { increment: 2 } },
    });
  });

  it('update of text only leaves the aggregate alone', async () => {
    const { service, tx } = setup();
    await service.update(author, 'r1', { text: 'better now' });
    expect(tx.restaurant.update).not.toHaveBeenCalled();
  });

  it('update rejects a concurrent modification instead of applying a stale delta', async () => {
    const { service, tx } = setup();
    tx.review.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.update(author, 'r1', { rating: 5 }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.restaurant.update).not.toHaveBeenCalled();
  });

  it("forbids editing someone else's review", async () => {
    const { service } = setup();
    await expect(
      service.update(other, 'r1', { rating: 1 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('remove subtracts the rating; admins may remove any review', async () => {
    const { service, tx } = setup();
    await service.remove(admin, 'r1');
    expect(tx.restaurant.update).toHaveBeenCalledWith({
      where: { id: 'rest1' },
      data: { ratingSum: { decrement: 3 }, ratingCount: { decrement: 1 } },
    });
    await expect(service.remove(other, 'r1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('rate creates a text-less review the first time and logs RATING with its value', async () => {
    const { service, tx } = setup();
    tx.review.findUnique.mockResolvedValueOnce(null);
    await service.rate(author, 'rest1', { rating: 4 });
    expect(tx.review.create.mock.calls[0][0].data).toEqual({
      userId: 'u1',
      restaurantId: 'rest1',
      rating: 4,
    });
    expect(tx.restaurant.update.mock.calls[0][0].data).toEqual({
      ratingSum: { increment: 4 },
      ratingCount: { increment: 1 },
    });
    expect(tx.interaction.create.mock.calls[0][0].data).toMatchObject({
      type: 'RATING',
      value: 4,
    });
  });

  it('rate changes an existing rating by its delta only (3 -> 1 subtracts 2)', async () => {
    const { service, tx } = setup();
    await service.rate(author, 'rest1', { rating: 1 });
    expect(tx.review.create).not.toHaveBeenCalled();
    expect(tx.restaurant.update.mock.calls[0][0].data).toEqual({
      ratingSum: { increment: -2 },
    });
  });
});
