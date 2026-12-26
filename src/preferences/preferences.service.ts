import { Injectable } from '@nestjs/common';
import type { UserPreference } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { PreferencesInput } from './preferences.schemas.js';

export type Preferences = Omit<UserPreference, 'userId'> & {
  onboarded: boolean;
};

const EMPTY: Omit<Preferences, 'updatedAt'> & { updatedAt: Date | null } = {
  cuisines: [],
  priceLevels: [],
  dietary: [],
  homeLatitude: null,
  homeLongitude: null,
  maxDistanceKm: 10,
  onboarded: false,
  updatedAt: null,
};

@Injectable()
export class PreferencesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Returns defaults with onboarded=false when the user hasn't onboarded yet. */
  async get(userId: string): Promise<typeof EMPTY | Preferences> {
    const stored = await this.prisma.userPreference.findUnique({
      where: { userId },
    });
    if (!stored) return EMPTY;
    const { userId: _userId, ...rest } = stored;
    return { ...rest, onboarded: true };
  }

  /** PUT semantics: the body replaces the whole preference set. */
  async replace(userId: string, input: PreferencesInput): Promise<Preferences> {
    const { userId: _userId, ...rest } =
      await this.prisma.userPreference.upsert({
        where: { userId },
        create: { userId, ...input },
        update: input,
      });
    return { ...rest, onboarded: true };
  }
}
