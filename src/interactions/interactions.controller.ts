import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser, CurrentUser } from '../common/decorators.js';
import type { Page } from '../common/pagination.js';
import { ApiZodBody, ApiZodQuery } from '../common/zod.js';
import { uuidSchema } from '../restaurants/restaurants.schemas.js';
import {
  type ListSavedQuery,
  type RecordInteractionsInput,
  listSavedQuerySchema,
  recordInteractionsSchema,
} from './interactions.schemas.js';
import { InteractionsService, type SavedItem } from './interactions.service.js';

@ApiTags('interactions')
@ApiBearerAuth()
@Controller()
export class InteractionsController {
  constructor(private readonly interactions: InteractionsService) {}

  @Post('interactions')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiZodBody(recordInteractionsSchema)
  record(
    @CurrentUser() user: AuthUser,
    @Body({ schema: recordInteractionsSchema }) body: RecordInteractionsInput,
  ): Promise<{ recorded: number }> {
    return this.interactions.record(user.id, body);
  }

  @Get('users/me/saved')
  @ApiZodQuery(listSavedQuerySchema)
  listSaved(
    @CurrentUser() user: AuthUser,
    @Query({ schema: listSavedQuerySchema }) query: ListSavedQuery,
  ): Promise<Page<SavedItem>> {
    return this.interactions.listSaved(user.id, query);
  }

  @Put('users/me/saved/:restaurantId')
  save(
    @CurrentUser() user: AuthUser,
    @Param('restaurantId', { schema: uuidSchema }) restaurantId: string,
  ): Promise<{ saved: true }> {
    return this.interactions.save(user.id, restaurantId);
  }

  @Delete('users/me/saved/:restaurantId')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsave(
    @CurrentUser() user: AuthUser,
    @Param('restaurantId', { schema: uuidSchema }) restaurantId: string,
  ): Promise<void> {
    return this.interactions.unsave(user.id, restaurantId);
  }
}
