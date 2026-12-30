import { ConflictException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { Env } from '../config/env.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AuthService, type UserWithProfile } from './auth.service.js';
import type { PasswordService } from './password.service.js';
import { hashRefreshToken } from './tokens.js';

const user: UserWithProfile = {
  id: 'user-1',
  email: 'a@b.test',
  passwordHash: 'hash',
  profile: { displayName: 'A' },
  role: 'USER',
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};

function setup() {
  const prisma = {
    user: { create: vi.fn(), findUnique: vi.fn() },
    refreshToken: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  };
  const jwt = { signAsync: vi.fn().mockResolvedValue('access.jwt') };
  const passwords = {
    hash: vi.fn().mockResolvedValue('hash'),
    verify: vi.fn(),
  };
  const config = {
    get: vi.fn(
      (key: keyof Env) =>
        ({ JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TOKEN_TTL_DAYS: 30 })[
          key as string
        ],
    ),
  };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    jwt as unknown as JwtService,
    passwords as unknown as PasswordService,
    config as unknown as ConfigService<Env, true>,
  );
  return { service, prisma, jwt, passwords };
}

const storedToken = (overrides: object = {}) => ({
  id: 'rt-1',
  userId: user.id,
  familyId: 'family-1',
  tokenHash: hashRefreshToken('presented-token'),
  expiresAt: new Date(Date.now() + 60_000),
  revokedAt: null,
  rotatedAt: null,
  createdAt: new Date(),
  user,
  ...overrides,
});

describe('AuthService', () => {
  it('register returns tokens and stores only the refresh token hash', async () => {
    const { service, prisma } = setup();
    prisma.user.create.mockResolvedValue(user);

    const result = await service.register({
      email: user.email,
      password: 'password1',
      displayName: 'A',
    });

    expect(result.accessToken).toBe('access.jwt');
    expect(result.user).not.toHaveProperty('passwordHash');
    expect(result.user.displayName).toBe('A');
    // the profile is created in the same nested write as the account
    expect(prisma.user.create.mock.calls[0][0].data.profile).toEqual({
      create: { displayName: 'A' },
    });
    const stored = prisma.refreshToken.create.mock.calls[0][0].data;
    expect(stored.tokenHash).toBe(hashRefreshToken(result.refreshToken));
    expect(stored.tokenHash).not.toBe(result.refreshToken);
  });

  it('register maps a duplicate email to 409', async () => {
    const { service, prisma } = setup();
    prisma.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(
      service.register({
        email: user.email,
        password: 'password1',
        displayName: 'A',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('login gives the same error for unknown email and wrong password', async () => {
    const { service, prisma, passwords } = setup();
    passwords.verify.mockResolvedValue(false);

    prisma.user.findUnique.mockResolvedValue(null);
    const unknown = await service
      .login({ email: 'x@y.test', password: 'p' })
      .then(
        () => new Error('expected rejection'),
        (e: Error) => e,
      );
    prisma.user.findUnique.mockResolvedValue(user);
    const wrong = await service
      .login({ email: user.email, password: 'p' })
      .then(
        () => new Error('expected rejection'),
        (e: Error) => e,
      );

    expect(unknown).toBeInstanceOf(UnauthorizedException);
    expect(wrong).toBeInstanceOf(UnauthorizedException);
    expect(unknown.message).toBe(wrong.message);
    // The unknown-email path still ran a password verification (timing).
    expect(passwords.verify).toHaveBeenCalledWith(null, 'p');
  });

  it('refresh spends the token and issues a new one in the same family', async () => {
    const { service, prisma } = setup();
    prisma.refreshToken.findUnique.mockResolvedValue(storedToken());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.refresh('presented-token');

    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'rt-1', rotatedAt: null, revokedAt: null },
      data: { rotatedAt: expect.any(Date) },
    });
    expect(prisma.refreshToken.create.mock.calls[0][0].data.familyId).toBe(
      'family-1',
    );
    expect(result.refreshToken).not.toBe('presented-token');
  });

  it('refresh with an already-rotated token revokes the whole family', async () => {
    const { service, prisma } = setup();
    prisma.refreshToken.findUnique.mockResolvedValue(
      storedToken({ rotatedAt: new Date() }),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 3 });

    await expect(service.refresh('presented-token')).rejects.toThrow(/reuse/);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: 'family-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('refresh losing a race (0 rows updated) is treated as reuse', async () => {
    const { service, prisma } = setup();
    prisma.refreshToken.findUnique.mockResolvedValue(storedToken());
    prisma.refreshToken.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValue({ count: 1 });

    await expect(service.refresh('presented-token')).rejects.toThrow(/reuse/);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('refresh rejects unknown and expired tokens', async () => {
    const { service, prisma } = setup();
    prisma.refreshToken.findUnique.mockResolvedValue(null);
    await expect(service.refresh('nope')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    prisma.refreshToken.findUnique.mockResolvedValue(
      storedToken({ expiresAt: new Date(Date.now() - 1) }),
    );
    await expect(service.refresh('presented-token')).rejects.toThrow(/expired/);
  });
});
