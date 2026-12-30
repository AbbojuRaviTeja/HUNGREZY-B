import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import {
  type AuthUser,
  IS_PUBLIC_KEY,
  ROLES_KEY,
} from '../common/decorators.js';
import type { Role } from '../generated/prisma/client.js';
import type { JwtPayload } from './auth.service.js';

/**
 * Global guard: every route needs a valid access token unless marked @Public().
 * Secure by default, so forgetting a decorator fails closed.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthUser }>();
    const [scheme, token] = request.headers.authorization?.split(' ') ?? [];
    const hasToken = scheme === 'Bearer' && Boolean(token);

    // Public routes still recognise a signed-in caller (e.g. to attribute a
    // "similar" list to them), but a missing or bad token never blocks them.
    if (isPublic) {
      if (hasToken)
        request.user = await this.verify(token).catch(() => undefined);
      return true;
    }
    if (!hasToken) throw new UnauthorizedException('Missing bearer token');
    try {
      request.user = await this.verify(token);
      return true;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }

  private async verify(token: string): Promise<AuthUser> {
    const payload = await this.jwt.verifyAsync<JwtPayload>(token);
    return { id: payload.sub, email: payload.email, role: payload.role };
  }
}

/**
 * Runs after JwtAuthGuard. The role comes from the token, so a role change
 * takes effect at the next refresh (at most JWT_ACCESS_TTL_SECONDS later).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!roles || roles.length === 0) return true;

    const user = context.switchToHttp().getRequest<{ user?: AuthUser }>().user;
    if (!user || !roles.includes(user.role))
      throw new ForbiddenException('Insufficient role');
    return true;
  }
}
