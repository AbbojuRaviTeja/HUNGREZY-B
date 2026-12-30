import { BadRequestException, Injectable } from '@nestjs/common';
import { AppCache } from '../cache/app-cache.service.js';
import { userRecScope } from '../cache/cache-keys.js';
import { slugify } from '../common/slug.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { PreferencesInput } from './preferences.schemas.js';

export interface Preferences {
  cuisines: string[];
  priceLevels: number[];
  dietary: string[];
  homeLatitude: number | null;
  homeLongitude: number | null;
  maxDistanceKm: number;
  onboarded: boolean;
  updatedAt: Date | null;
}

const EMPTY: Preferences = {
  cuisines: [],
  priceLevels: [],
  dietary: [],
  homeLatitude: null,
  homeLongitude: null,
  maxDistanceKm: 10,
  onboarded: false,
  updatedAt: null,
};

const include = {
  cuisines: { select: { cuisine: { select: { name: true } } } },
} as const;

@Injectable()
export class PreferencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: AppCache,
  ) {}

  /** Returns defaults with onboarded=false when the user hasn't onboarded yet. */
  async get(userId: string): Promise<Preferences> {
    const stored = await this.prisma.userPreference.findUnique({
      where: { userId },
      include,
    });
    if (!stored) return EMPTY;
    return {
      cuisines: stored.cuisines.map((c) => c.cuisine.name).sort(),
      priceLevels: stored.priceLevels,
      dietary: stored.dietary,
      homeLatitude: stored.homeLatitude,
      homeLongitude: stored.homeLongitude,
      maxDistanceKm: stored.maxDistanceKm,
      onboarded: true,
      updatedAt: stored.updatedAt,
    };
  }

  /**
   * PUT semantics: the body replaces the whole preference set. Cuisines must be
   * ones the catalogue knows (GET /cuisines); the preference row and its cuisine
   * links are rewritten in one transaction, so a reader never sees half of it.
   */
  async replace(userId: string, input: PreferencesInput): Promise<Preferences> {
    const slugs = input.cuisines.map(slugify);
    const known = await this.prisma.cuisine.findMany({
      where: { slug: { in: slugs } },
      select: { id: true, slug: true },
    });
    const idBySlug = new Map(known.map((c) => [c.slug, c.id]));
    const unknown = input.cuisines.filter((_, i) => !idBySlug.has(slugs[i]));
    if (unknown.length > 0) {
      throw new BadRequestException({
        message: 'Unknown cuisine',
        details: unknown.map((name) => ({ path: 'cuisines', message: name })),
      });
    }
    const { cuisines: _names, ...fields } = input;
    await this.prisma.$transaction(async (tx) => {
      await tx.userPreference.upsert({
        where: { userId },
        create: { userId, ...fields },
        update: fields,
      });
      await tx.userCuisinePreference.deleteMany({ where: { userId } });
      await tx.userCuisinePreference.createMany({
        data: [...new Set(idBySlug.values())].map((cuisineId) => ({
          userId,
          cuisineId,
        })),
      });
    });
    // A significant change: the user's cached rankings must not be served again.
    await this.cache.bump(userRecScope(userId));
    return this.get(userId);
  }
}
