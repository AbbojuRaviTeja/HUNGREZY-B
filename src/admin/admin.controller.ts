import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { type PublicUser, toPublicUser } from '../auth/auth.service.js';
import { Roles } from '../common/decorators.js';
import {
  type Page,
  decodeCursor,
  idCursorSchema,
  pageQuerySchema,
  toPage,
} from '../common/pagination.js';
import { ApiZodBody, ApiZodQuery } from '../common/zod.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MlClient } from '../recommendations/ml.client.js';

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
@ApiTags('admin')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ml: MlClient,
  ) {}

  @Get('users')
  @ApiZodQuery(listUsersSchema)
  async listUsers(
    @Query({ schema: listUsersSchema }) query: ListUsersQuery,
  ): Promise<Page<PublicUser>> {
    const cursor = query.cursor
      ? decodeCursor(query.cursor, idCursorSchema)
      : undefined;
    const rows = await this.prisma.user.findMany({
      where: query.q
        ? {
            OR: [
              { email: { contains: query.q, mode: 'insensitive' } },
              { displayName: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {},
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: query.limit + 1,
      ...(cursor && { cursor: { id: cursor.id }, skip: 1 }),
    });
    return toPage(rows.map(toPublicUser), query.limit, (last) => ({
      id: last.id,
    }));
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
      }),
    );
  }

  @Get('ml/health')
  mlHealth() {
    return this.ml.health();
  }
}
