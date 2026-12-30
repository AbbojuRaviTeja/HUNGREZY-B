import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../common/decorators.js';
import type { Page } from '../common/pagination.js';
import { ApiZodQuery } from '../common/zod.js';
import { uuidSchema } from '../restaurants/restaurants.schemas.js';
import {
  type ListSavedQuery,
  type SavedItem,
  SavedService,
  listSavedQuerySchema,
} from './saved.service.js';

@ApiTags('saved restaurants')
@ApiBearerAuth()
@Controller('users/me/saved')
export class SavedController {
  constructor(private readonly saved: SavedService) {}

  @Get()
  @ApiZodQuery(listSavedQuerySchema)
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: listSavedQuerySchema }) query: ListSavedQuery,
  ): Promise<Page<SavedItem>> {
    return this.saved.list(user.id, query);
  }

  @Put(':restaurantId')
  save(
    @CurrentUser() user: AuthUser,
    @Param('restaurantId', { schema: uuidSchema }) restaurantId: string,
  ): Promise<{ saved: true }> {
    return this.saved.save(user.id, restaurantId);
  }

  @Delete(':restaurantId')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsave(
    @CurrentUser() user: AuthUser,
    @Param('restaurantId', { schema: uuidSchema }) restaurantId: string,
  ): Promise<void> {
    return this.saved.unsave(user.id, restaurantId);
  }
}
