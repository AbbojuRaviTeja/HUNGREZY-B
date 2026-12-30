import { Injectable } from '@nestjs/common';
import { recommendationCtr } from '../generated/prisma/sql.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface CtrRow {
  kind: string;
  modelVersion: string;
  served: number;
  exposed: number;
  clicks: number;
  /** clicks / exposed: only items the user actually saw count. */
  ctr: number | null;
}

const rate = (num: number, den: number) =>
  den === 0 ? null : Math.round((num / den) * 10_000) / 10_000;

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(days: number) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const active = { deletedAt: null };
    const [
      users,
      newUsers,
      restaurants,
      reviews,
      interactionsByType,
      lists,
      feedbackByType,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { createdAt: { gte: since } } }),
      this.prisma.restaurant.count({ where: active }),
      this.prisma.review.count(),
      this.prisma.interaction.groupBy({
        by: ['type'],
        where: { occurredAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.recommendationRequest.groupBy({
        by: ['fallback'],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
        _avg: { latencyMs: true },
      }),
      this.prisma.recommendationFeedback.groupBy({
        by: ['type'],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
      }),
    ]);
    const listCount = lists.reduce((n, g) => n + g._count._all, 0);
    const fallbackLists = lists.find((g) => g.fallback)?._count._all ?? 0;
    return {
      windowDays: days,
      users: { total: users, new: newUsers },
      restaurants,
      reviews,
      interactions: Object.fromEntries(
        interactionsByType.map((group) => [group.type, group._count._all]),
      ),
      recommendations: {
        lists: listCount,
        fallbackShare: rate(fallbackLists, listCount),
        feedback: Object.fromEntries(
          feedbackByType.map((group) => [group.type, group._count._all]),
        ),
      },
    };
  }

  async recommendationCtr(days: number): Promise<CtrRow[]> {
    const rows = await this.prisma.$queryRawTyped(recommendationCtr(days));
    return rows.map((row) => {
      // COUNT(*) is bigint in Postgres; these counts fit comfortably in a JS number.
      const exposed = Number(row.exposed ?? 0);
      const clicks = Number(row.clicks ?? 0);
      return {
        kind: row.kind ?? 'unknown',
        modelVersion: row.modelVersion ?? 'popularity',
        served: Number(row.served ?? 0),
        exposed,
        clicks,
        ctr: rate(clicks, exposed),
      };
    });
  }
}
