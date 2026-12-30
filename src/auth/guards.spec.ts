import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC_KEY, ROLES_KEY } from '../common/decorators.js';
import { JwtAuthGuard, RolesGuard } from './guards.js';

function contextWith(request: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function reflectorWith(metadata: Record<string, unknown>): Reflector {
  return {
    getAllAndOverride: (key: string) => metadata[key],
  } as unknown as Reflector;
}

describe('JwtAuthGuard', () => {
  const jwt = { verifyAsync: vi.fn() };

  it('lets @Public() routes through without a token', async () => {
    const guard = new JwtAuthGuard(
      jwt as unknown as JwtService,
      reflectorWith({ [IS_PUBLIC_KEY]: true }),
    );
    await expect(guard.canActivate(contextWith({ headers: {} }))).resolves.toBe(
      true,
    );
  });

  it('recognises a valid token on a public route and ignores a bad one', async () => {
    const guard = new JwtAuthGuard(
      jwt as unknown as JwtService,
      reflectorWith({ [IS_PUBLIC_KEY]: true }),
    );
    jwt.verifyAsync.mockResolvedValueOnce({
      sub: 'u1',
      email: 'a@b.test',
      role: 'USER',
    });
    const signedIn: Record<string, unknown> = {
      headers: { authorization: 'Bearer good' },
    };
    await expect(guard.canActivate(contextWith(signedIn))).resolves.toBe(true);
    expect(signedIn.user).toEqual({
      id: 'u1',
      email: 'a@b.test',
      role: 'USER',
    });

    jwt.verifyAsync.mockRejectedValueOnce(new Error('expired'));
    const stale: Record<string, unknown> = {
      headers: { authorization: 'Bearer old' },
    };
    await expect(guard.canActivate(contextWith(stale))).resolves.toBe(true);
    expect(stale.user).toBeUndefined();
  });

  it('rejects a missing or non-bearer Authorization header', async () => {
    const guard = new JwtAuthGuard(
      jwt as unknown as JwtService,
      reflectorWith({}),
    );
    await expect(
      guard.canActivate(contextWith({ headers: {} })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      guard.canActivate(
        contextWith({ headers: { authorization: 'Basic abc' } }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('puts the verified user on the request', async () => {
    jwt.verifyAsync.mockResolvedValue({
      sub: 'u1',
      email: 'a@b.test',
      role: 'USER',
    });
    const request: Record<string, unknown> = {
      headers: { authorization: 'Bearer good' },
    };
    const guard = new JwtAuthGuard(
      jwt as unknown as JwtService,
      reflectorWith({}),
    );

    await expect(guard.canActivate(contextWith(request))).resolves.toBe(true);
    expect(request.user).toEqual({ id: 'u1', email: 'a@b.test', role: 'USER' });
  });

  it('maps a bad signature or expiry to 401', async () => {
    jwt.verifyAsync.mockRejectedValue(new Error('jwt expired'));
    const guard = new JwtAuthGuard(
      jwt as unknown as JwtService,
      reflectorWith({}),
    );
    await expect(
      guard.canActivate(
        contextWith({ headers: { authorization: 'Bearer old' } }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('RolesGuard', () => {
  it('allows routes without @Roles()', () => {
    expect(new RolesGuard(reflectorWith({})).canActivate(contextWith({}))).toBe(
      true,
    );
  });

  it('allows matching roles and forbids others', () => {
    const guard = new RolesGuard(reflectorWith({ [ROLES_KEY]: ['ADMIN'] }));
    expect(guard.canActivate(contextWith({ user: { role: 'ADMIN' } }))).toBe(
      true,
    );
    expect(() =>
      guard.canActivate(contextWith({ user: { role: 'USER' } })),
    ).toThrow(ForbiddenException);
  });
});
