import { BadRequestException } from '@nestjs/common';
import { memoryAppCache } from '../cache/testing.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { PreferencesService } from './preferences.service.js';

function setup() {
  const tx = {
    userPreference: { upsert: vi.fn() },
    userCuisinePreference: { deleteMany: vi.fn(), createMany: vi.fn() },
  };
  const prisma = {
    cuisine: {
      findMany: vi.fn().mockResolvedValue([
        { id: 1, slug: 'thai' },
        { id: 2, slug: 'sushi-bars' },
      ]),
    },
    userPreference: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const cache = memoryAppCache();
  return {
    service: new PreferencesService(prisma as unknown as PrismaService, cache),
    prisma,
    tx,
    cache,
  };
}

const input = {
  cuisines: ['Thai', 'sushi bars'],
  priceLevels: [1, 2],
  dietary: [],
  homeLatitude: null,
  homeLongitude: null,
  maxDistanceKm: 10,
};

describe('PreferencesService.replace', () => {
  it('links cuisines by slug and rewrites them in one transaction', async () => {
    const { service, tx } = setup();
    await service.replace('u1', input);
    expect(tx.userCuisinePreference.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1' },
    });
    expect(tx.userCuisinePreference.createMany.mock.calls[0][0].data).toEqual([
      { userId: 'u1', cuisineId: 1 },
      { userId: 'u1', cuisineId: 2 },
    ]);
    expect(tx.userPreference.upsert.mock.calls[0][0].create).not.toHaveProperty(
      'cuisines',
    );
  });

  it("invalidates the user's cached recommendations", async () => {
    const { service, cache } = setup();
    await service.replace('u1', input);
    expect(cache.bump).toHaveBeenCalledWith('recs:user:u1');
  });

  it('rejects cuisines the catalogue does not know, naming them', async () => {
    const { service, tx, cache } = setup();
    const error = await service
      .replace('u1', { ...input, cuisines: ['Thai', 'Martian'] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      details: [{ path: 'cuisines', message: 'Martian' }],
    });
    expect(tx.userPreference.upsert).not.toHaveBeenCalled();
    expect(cache.bump).not.toHaveBeenCalled();
  });
});
