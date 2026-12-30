import { Injectable } from '@nestjs/common';
import type {
  CandidateSource,
  FeedbackType,
  Prisma,
  RecommendationKind,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { summaryInclude } from '../restaurants/restaurant.view.js';

export interface LoggedItem {
  restaurantId: string;
  position: number;
  score: number;
  source: CandidateSource;
}

export interface RequestLog {
  id: string;
  userId: string | null;
  kind: RecommendationKind;
  modelVersion: string | null;
  seedRestaurantId?: string;
  k: number;
  fallback: boolean;
  usedLocation: boolean;
  radiusKm?: number;
  hour?: number;
  diversity?: number;
  cuisine?: string;
  latencyMs: number;
  items: readonly LoggedItem[];
}

/** Refresh ModelVersion.lastSeenAt at most this often (not on every request). */
const SEEN_REFRESH_MS = 60 * 60 * 1000;

/** Recommendation tracking tables: requests, impressions, feedback, model versions. */
@Injectable()
export class RecommendationLogRepository {
  private readonly modelIds = new Map<string, { id: number; seenAt: number }>();

  constructor(private readonly prisma: PrismaService) {}

  /** Id of the ModelVersion row, registering the version the first time it is seen. */
  async modelVersionId(version: string): Promise<number> {
    const known = this.modelIds.get(version);
    if (known && Date.now() - known.seenAt < SEEN_REFRESH_MS) return known.id;
    const row = await this.prisma.modelVersion.upsert({
      where: { version },
      create: { version },
      update: { lastSeenAt: new Date() },
      select: { id: true },
    });
    this.modelIds.set(version, { id: row.id, seenAt: Date.now() });
    return row.id;
  }

  /** The request and all its items in one transaction. */
  async record(log: RequestLog): Promise<void> {
    const modelVersionId = log.modelVersion
      ? await this.modelVersionId(log.modelVersion)
      : null;
    await this.prisma.$transaction([
      this.prisma.recommendationRequest.create({
        data: {
          id: log.id,
          userId: log.userId,
          kind: log.kind,
          modelVersionId,
          seedRestaurantId: log.seedRestaurantId,
          k: log.k,
          fallback: log.fallback,
          usedLocation: log.usedLocation,
          radiusKm: log.radiusKm,
          hour: log.hour,
          diversity: log.diversity,
          cuisine: log.cuisine,
          latencyMs: log.latencyMs,
        },
      }),
      this.prisma.recommendationImpression.createMany({
        data: log.items.map((item) => ({ requestId: log.id, ...item })),
      }),
    ]);
  }

  findOwnedRequest(requestId: string, userId: string) {
    return this.prisma.recommendationRequest.findFirst({
      where: { id: requestId, userId },
      select: { id: true, impressions: { select: { restaurantId: true } } },
    });
  }

  /**
   * Upserts the feedback; when it is new or changed type, also writes the
   * interaction it implies (NOT_INTERESTED -> DISMISS, ALREADY_VISITED -> VISIT)
   * in the same transaction, so retries never duplicate the side effect.
   */
  saveFeedback(input: {
    requestId: string;
    userId: string;
    restaurantId: string;
    type: FeedbackType;
    comment?: string;
  }) {
    const key = {
      requestId_userId_restaurantId: {
        requestId: input.requestId,
        userId: input.userId,
        restaurantId: input.restaurantId,
      },
    };
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.recommendationFeedback.findUnique({ where: key });
      const saved = await tx.recommendationFeedback.upsert({
        where: key,
        create: { ...input },
        update: { type: input.type, comment: input.comment ?? null },
      });
      const implied =
        input.type === 'NOT_INTERESTED'
          ? 'DISMISS'
          : input.type === 'ALREADY_VISITED'
            ? 'VISIT'
            : null;
      if (implied && before?.type !== input.type) {
        await tx.interaction.create({
          data: {
            userId: input.userId,
            restaurantId: input.restaurantId,
            type: implied,
            surface: 'RECOMMENDATION',
            requestId: input.requestId,
          },
        });
      }
      return saved;
    });
  }

  /** The user's lists, newest first, keyset on (createdAt desc, id). */
  history(userId: string, limit: number, cursor?: { t: string; id: string }) {
    const where: Prisma.RecommendationRequestWhereInput = {
      userId,
      ...(cursor && {
        createdAt: { lte: new Date(cursor.t) },
        OR: [
          { createdAt: { lt: new Date(cursor.t) } },
          { createdAt: new Date(cursor.t), id: { gt: cursor.id } },
        ],
      }),
    };
    return this.prisma.recommendationRequest.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      select: {
        id: true,
        kind: true,
        createdAt: true,
        fallback: true,
        seedRestaurantId: true,
        modelVersion: { select: { version: true } },
        impressions: {
          orderBy: { position: 'asc' },
          select: {
            position: true,
            score: true,
            source: true,
            exposedAt: true,
            restaurant: { include: summaryInclude },
          },
        },
        feedback: {
          where: { userId },
          select: { restaurantId: true, type: true },
        },
      },
    });
  }
}
