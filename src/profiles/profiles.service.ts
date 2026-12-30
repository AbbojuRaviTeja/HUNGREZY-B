import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { UpdateMyProfileInput } from './profiles.schemas.js';

export interface MyProfile {
  userId: string;
  displayName: string;
  bio: string | null;
  avatarUrl: string | null;
  homeCity: string | null;
  updatedAt: Date;
}

/** What anyone may see: no email, no role, no preferences, no location. */
export interface PublicProfile {
  userId: string;
  displayName: string;
  bio: string | null;
  avatarUrl: string | null;
  memberSince: Date;
  reviewCount: number;
}

@Injectable()
export class ProfilesService {
  constructor(private readonly prisma: PrismaService) {}

  async getMine(userId: string): Promise<MyProfile> {
    const profile = await this.prisma.userProfile.findUnique({
      where: { userId },
    });
    if (!profile) throw new NotFoundException('Profile not found');
    return profile;
  }

  async updateMine(
    userId: string,
    input: UpdateMyProfileInput,
  ): Promise<MyProfile> {
    return this.prisma.userProfile.update({ where: { userId }, data: input });
  }

  async getPublic(userId: string): Promise<PublicProfile> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        createdAt: true,
        profile: { select: { displayName: true, bio: true, avatarUrl: true } },
        _count: { select: { reviews: true } },
      },
    });
    if (!user?.profile) throw new NotFoundException('Profile not found');
    return {
      userId: user.id,
      displayName: user.profile.displayName,
      bio: user.profile.bio,
      avatarUrl: user.profile.avatarUrl,
      memberSince: user.createdAt,
      reviewCount: user._count.reviews,
    };
  }
}
