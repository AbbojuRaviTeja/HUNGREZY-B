import { Injectable } from '@nestjs/common';
import { recommendationCtr } from '../generated/prisma/sql.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface CtrRow {
  source: string;
  modelVersion: string;
  impressions: number;
  clicks: number;
  ctr: number | null;
}

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(days: number) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const [users, newUsers, restaurants, reviews, interactionsByType] =
      await Promise.all([
        this.prisma.user.count(),
        this.prisma.user.count({ where: { createdAt: { gte: since } } }),
        this.prisma.restaurant.count(),
        this.prisma.review.count(),
        this.prisma.interaction.groupBy({
          by: ['type'],
          where: { createdAt: { gte: since } },
          _count: { _all: true },
        }),
      ]);
    return {
      windowDays: days,
      users: { total: users, new: newUsers },
      restaurants,
      reviews,
      interactions: Object.fromEntries(
        interactionsByType.map((group) => [group.type, group._count._all]),
      ),
    };
  }

  async recommendationCtr(days: number): Promise<CtrRow[]> {
    const rows = await this.prisma.$queryRawTyped(recommendationCtr(days));
    return rows.map((row) => {
      // COUNT(*) is bigint in Postgres; these counts fit comfortably in a JS number.
      const impressions = Number(row.impressions ?? 0);
      const clicks = Number(row.clicks ?? 0);
      return {
        source: row.source ?? 'unknown',
        modelVersion: row.modelVersion ?? 'popularity',
        impressions,
        clicks,
        ctr:
          impressions === 0
            ? null
            : Math.round((clicks / impressions) * 10_000) / 10_000,
      };
    });
  }
}
