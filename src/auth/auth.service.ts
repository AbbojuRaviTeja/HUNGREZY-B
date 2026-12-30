import {
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import type { Env } from '../config/env.js';
import { Prisma, type Role, type User } from '../generated/prisma/client.js';

/** A user row with the profile fields the API shows. */
export type UserWithProfile = User & {
  profile: { displayName: string } | null;
};

/** Include this on every user query whose result goes through toPublicUser. */
export const withProfile = {
  profile: { select: { displayName: true } },
} as const;
import { PrismaService } from '../prisma/prisma.service.js';
import type { LoginInput, RegisterInput } from './auth.schemas.js';
import { PasswordService } from './password.service.js';
import { generateRefreshToken, hashRefreshToken } from './tokens.js';

export interface JwtPayload {
  sub: string;
  email: string;
  role: Role;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  createdAt: Date;
}

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
}

export function toPublicUser(user: UserWithProfile): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.profile?.displayName ?? '',
    role: user.role,
    createdAt: user.createdAt,
  };
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly passwords: PasswordService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async register(input: RegisterInput): Promise<AuthResult> {
    const passwordHash = await this.passwords.hash(input.password);
    try {
      const user = await this.prisma.user.create({
        // Account and profile in one nested write (one transaction).
        data: {
          email: input.email,
          passwordHash,
          profile: { create: { displayName: input.displayName } },
        },
        include: withProfile,
      });
      return this.issueTokens(user, randomUUID());
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  async login(input: LoginInput): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      include: withProfile,
    });
    const valid = await this.passwords.verify(
      user?.passwordHash ?? null,
      input.password,
    );
    // Same message for "no such user" and "wrong password": no account enumeration.
    if (!user || !valid)
      throw new UnauthorizedException('Invalid email or password');
    return this.issueTokens(user, randomUUID());
  }

  /**
   * Rotation: the presented token is spent and a new one in the same family is
   * returned. A token that was already spent being presented again means two
   * parties hold it (it leaked), so the whole family is revoked and both must
   * log in again.
   */
  async refresh(refreshToken: string): Promise<AuthResult> {
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(refreshToken) },
      include: { user: { include: withProfile } },
    });
    if (!stored) throw new UnauthorizedException('Invalid refresh token');

    if (stored.revokedAt || stored.rotatedAt) {
      await this.revokeFamily(stored.familyId);
      this.logger.warn(
        `Refresh token reuse detected; revoked family ${stored.familyId}`,
      );
      throw new UnauthorizedException(
        'Refresh token reuse detected; please log in again',
      );
    }
    if (stored.expiresAt <= new Date())
      throw new UnauthorizedException('Refresh token expired');

    // Conditional update: if two requests race with the same token, only one
    // sees count === 1; the other is treated as reuse.
    const spent = await this.prisma.refreshToken.updateMany({
      where: { id: stored.id, rotatedAt: null, revokedAt: null },
      data: { rotatedAt: new Date() },
    });
    if (spent.count !== 1) {
      await this.revokeFamily(stored.familyId);
      throw new UnauthorizedException(
        'Refresh token reuse detected; please log in again',
      );
    }
    return this.issueTokens(stored.user, stored.familyId);
  }

  /** Ends the session the token belongs to (its whole family). Idempotent. */
  async logout(refreshToken: string): Promise<void> {
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(refreshToken) },
      select: { familyId: true },
    });
    if (stored) await this.revokeFamily(stored.familyId);
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueTokens(
    user: UserWithProfile,
    familyId: string,
  ): Promise<AuthResult> {
    const accessTtl = this.config.get('JWT_ACCESS_TTL_SECONDS', {
      infer: true,
    });
    const refreshTtlDays = this.config.get('REFRESH_TOKEN_TTL_DAYS', {
      infer: true,
    });

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
    };
    const accessToken = await this.jwt.signAsync(payload, {
      expiresIn: accessTtl,
    });

    const refreshToken = generateRefreshToken();
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: hashRefreshToken(refreshToken),
        expiresAt: new Date(Date.now() + refreshTtlDays * 24 * 60 * 60 * 1000),
      },
    });

    return {
      user: toPublicUser(user),
      accessToken,
      accessTokenExpiresIn: accessTtl,
      refreshToken,
    };
  }
}
