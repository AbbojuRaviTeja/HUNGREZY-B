import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  type PublicUser,
  toPublicUser,
  withProfile,
} from '../auth/auth.service.js';
import { PasswordService } from '../auth/password.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  ChangePasswordInput,
  UpdateProfileInput,
} from './users.schemas.js';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
  ) {}

  async getMe(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: withProfile,
    });
    if (!user) throw new NotFoundException('User not found');
    return toPublicUser(user);
  }

  /** Account-level shortcut kept for existing clients; ProfilesModule owns the rest. */
  async updateProfile(
    userId: string,
    input: UpdateProfileInput,
  ): Promise<PublicUser> {
    await this.prisma.userProfile.update({ where: { userId }, data: input });
    return this.getMe(userId);
  }

  /**
   * Changing the password signs out every other session: all refresh tokens
   * are revoked in the same transaction as the hash update.
   */
  async changePassword(
    userId: string,
    input: ChangePasswordInput,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (
      !(await this.passwords.verify(user.passwordHash, input.currentPassword))
    ) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    const passwordHash = await this.passwords.hash(input.newPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { passwordHash },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
  }

  /**
   * Hard delete (right to erasure). Cascades to profile, preferences, tokens,
   * reviews, saves, interactions and feedback; recommendation logs keep their
   * rows with userId set to NULL, so aggregate metrics survive without the person.
   */
  async deleteMe(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const reviews = await tx.review.findMany({
        where: { userId },
        select: { restaurantId: true, rating: true },
      });
      // Take this user's ratings back out of each restaurant's aggregate.
      for (const review of reviews) {
        await tx.restaurant.update({
          where: { id: review.restaurantId },
          data: {
            ratingSum: { decrement: review.rating },
            ratingCount: { decrement: 1 },
          },
        });
      }
      await tx.user.delete({ where: { id: userId } });
    });
  }
}
