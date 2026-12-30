import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  type PublicUser,
  toPublicUser,
  withProfile,
} from '../auth/auth.service.js';
import { Roles } from '../common/decorators.js';
import {
  type Page,
  decodeCursor,
  pageQuerySchema,
  toPage,
} from '../common/pagination.js';
import { ApiZodBody, ApiZodQuery } from '../common/zod.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MlClient } from '../recommendations/ml.client.js';
import { RecommendationsService } from '../recommendations/recommendations.service.js';

const listUsersSchema = pageQuerySchema.extend({
  q: z.string().trim().min(1).max(100).optional(),
});
type ListUsersQuery = z.infer<typeof listUsersSchema>;

const setRoleSchema = z.object({ role: z.enum(['USER', 'ADMIN']) });
type SetRoleInput = z.infer<typeof setRoleSchema>;

/**
 * Admin-only operations. Review moderation is DELETE /reviews/:id (admins may
 * delete any review); restaurant edits are POST/PATCH /restaurants.
 */
const userCursorSchema = z.object({ t: z.iso.datetime(), id: z.uuid() });

@ApiTags('admin')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ml: MlClient,
    private readonly recommendations: RecommendationsService,
  ) {}

  @Get('users')
  @ApiZodQuery(listUsersSchema)
  async listUsers(
    @Query({ schema: listUsersSchema }) query: ListUsersQuery,
  ): Promise<Page<PublicUser>> {
    const cursor = query.cursor
      ? decodeCursor(query.cursor, userCursorSchema)
      : undefined;
    const search: Prisma.UserWhereInput = query.q
      ? {
          OR: [
            { email: { contains: query.q, mode: 'insensitive' } },
            {
              profile: {
                displayName: { contains: query.q, mode: 'insensitive' },
              },
            },
          ],
        }
      : {};
    // Explicit keyset on (createdAt DESC, id): see RestaurantsRepository.
    const after: Prisma.UserWhereInput = cursor
      ? {
          createdAt: { lte: new Date(cursor.t) },
          OR: [
            { createdAt: { lt: new Date(cursor.t) } },
            { createdAt: new Date(cursor.t), id: { gt: cursor.id } },
          ],
        }
      : {};
    const rows = await this.prisma.user.findMany({
      where: { AND: [search, after] },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      include: withProfile,
      take: query.limit + 1,
    });
    const page = toPage(rows, query.limit, (last) => ({
      t: last.createdAt.toISOString(),
      id: last.id,
    }));
    return { items: page.items.map(toPublicUser), nextCursor: page.nextCursor };
  }

  /** Takes effect when the user's current access token expires (<= 15 min). */
  @Patch('users/:id/role')
  @ApiZodBody(setRoleSchema)
  async setRole(
    @Param('id', { schema: z.uuid() }) id: string,
    @Body({ schema: setRoleSchema }) body: SetRoleInput,
  ): Promise<PublicUser> {
    return toPublicUser(
      await this.prisma.user.update({
        where: { id },
        data: { role: body.role },
        include: withProfile,
      }),
    );
  }

  @Get('ml/health')
  async mlHealth() {
    return { ...(await this.ml.health()), circuit: this.ml.circuit() };
  }

  /** Drops every cached ranking, e.g. right after a model rollback. */
  @Post('cache/recommendations/invalidate')
  @HttpCode(HttpStatus.NO_CONTENT)
  invalidateRecommendations(): Promise<void> {
    return this.recommendations.invalidateAll();
  }

  /** Every model build that has served lists, newest first, with usage counts. */
  @Get('model-versions')
  async modelVersions() {
    const rows = await this.prisma.modelVersion.findMany({
      orderBy: { firstSeenAt: 'desc' },
      include: { _count: { select: { requests: true } } },
    });
    return rows.map(({ _count, ...row }) => ({
      ...row,
      requests: _count.requests,
    }));
  }
}
