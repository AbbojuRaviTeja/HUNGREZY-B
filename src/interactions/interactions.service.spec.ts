import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { InteractionsRepository } from './interactions.repository.js';
import { recordInteractionsSchema } from './interactions.schemas.js';
import { InteractionsService } from './interactions.service.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const R1 = '11111111-1111-4111-8111-111111111111';
const REQ = '22222222-2222-4222-8222-222222222222';
const ev = (n: number, extra: Record<string, unknown> = {}) => ({
  clientEventId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  restaurantId: R1,
  type: 'CLICK' as const,
  ...extra,
});

function setup(owned: string[] = [REQ], inserted = 2) {
  const repo = {
    ownedRequestIds: vi.fn().mockResolvedValue(new Set(owned)),
    ingest: vi.fn().mockResolvedValue({ inserted }),
  };
  return {
    service: new InteractionsService(repo as unknown as InteractionsRepository),
    repo,
  };
}

describe('InteractionsService.record', () => {
  it('reports retried events as duplicates', async () => {
    const { service, repo } = setup([], 1);
    const out = await service.record('u1', { events: [ev(1), ev(2)] }, NOW);
    expect(out).toEqual({ received: 2, inserted: 1, duplicates: 1 });
    expect(repo.ingest.mock.calls[0][0][0]).toMatchObject({
      userId: 'u1',
      clientEventId: ev(1).clientEventId,
      occurredAt: NOW,
    });
  });

  it('keeps the client time inside the window and rejects times outside it', async () => {
    const { service, repo } = setup([], 1);
    const earlier = '2026-12-29T08:00:00.000Z';
    await service.record(
      'u1',
      { events: [ev(1, { occurredAt: earlier })] },
      NOW,
    );
    expect(repo.ingest.mock.calls[0][0][0].occurredAt).toEqual(
      new Date(earlier),
    );

    for (const occurredAt of ['2026-12-01T00:00:00Z', '2026-12-30T12:10:00Z']) {
      await expect(
        service.record('u1', { events: [ev(1, { occurredAt })] }, NOW),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it("rejects a requestId that is not one of the user's lists", async () => {
    const { service, repo } = setup([]);
    await expect(
      service.record(
        'u1',
        { events: [ev(1, { requestId: REQ, position: 2 })] },
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.ingest).not.toHaveBeenCalled();
  });

  it('maps an unknown restaurant to 400', async () => {
    const { service, repo } = setup();
    repo.ingest.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('fk', {
        code: 'P2003',
        clientVersion: 't',
      }),
    );
    await expect(
      service.record('u1', { events: [ev(1)] }, NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('recordInteractionsSchema', () => {
  it('requires unique clientEventIds, a requestId for a position, and client types only', () => {
    expect(
      recordInteractionsSchema.safeParse({ events: [ev(1), ev(1)] }).success,
    ).toBe(false);
    expect(
      recordInteractionsSchema.safeParse({ events: [ev(1, { position: 3 })] })
        .success,
    ).toBe(false);
    expect(
      recordInteractionsSchema.safeParse({ events: [ev(1, { type: 'SAVE' })] })
        .success,
    ).toBe(false);
    expect(
      recordInteractionsSchema.safeParse({
        events: [
          ev(1, { type: 'VISIT' }),
          ev(2, { type: 'SHARE', surface: 'DETAIL' }),
        ],
      }).success,
    ).toBe(true);
  });
});
