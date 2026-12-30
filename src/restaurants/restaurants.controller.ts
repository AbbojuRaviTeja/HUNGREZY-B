import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { Public, Roles } from '../common/decorators.js';
import type { Page } from '../common/pagination.js';
import { ApiZodBody, ApiZodQuery } from '../common/zod.js';
import { type MenuView, MenusService } from './menus.service.js';
import {
  type CreateMenuInput,
  type CreateRestaurantInput,
  type ListRestaurantsQuery,
  type UpdateRestaurantInput,
  createMenuSchema,
  createRestaurantSchema,
  listMenusQuerySchema,
  listRestaurantsQuerySchema,
  updateRestaurantSchema,
  uuidSchema,
} from './restaurants.schemas.js';
import {
  type RestaurantDetails,
  type RestaurantSummary,
  RestaurantsService,
} from './restaurants.service.js';

@ApiTags('restaurants')
@Controller('restaurants')
export class RestaurantsController {
  constructor(
    private readonly restaurants: RestaurantsService,
    private readonly menus: MenusService,
  ) {}

  /**
   * Search and browse. Filters: q (name), city, cuisine, category, minPrice,
   * maxPrice, minRating. Sort: popular | rating | name | newest. With lat/lng
   * it becomes a radius search (radiusKm), nearest first.
   */
  @Get()
  @Public()
  @ApiZodQuery(listRestaurantsQuerySchema)
  list(
    @Query({ schema: listRestaurantsQuerySchema }) query: ListRestaurantsQuery,
  ): Promise<Page<RestaurantSummary>> {
    return this.restaurants.list(query);
  }

  @Get(':id')
  @Public()
  get(
    @Param('id', { schema: uuidSchema }) id: string,
  ): Promise<RestaurantDetails> {
    return this.restaurants.getById(id);
  }

  @Post()
  @Roles('ADMIN')
  @ApiBearerAuth()
  @ApiZodBody(createRestaurantSchema)
  create(
    @Body({ schema: createRestaurantSchema }) body: CreateRestaurantInput,
  ): Promise<RestaurantDetails> {
    return this.restaurants.create(body);
  }

  @Patch(':id')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @ApiZodBody(updateRestaurantSchema)
  update(
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: updateRestaurantSchema }) body: UpdateRestaurantInput,
  ): Promise<RestaurantDetails> {
    return this.restaurants.update(id, body);
  }

  /** Deactivates the restaurant (soft delete); POST :id/restore undoes it. */
  @Delete(':id')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  deactivate(@Param('id', { schema: uuidSchema }) id: string): Promise<void> {
    return this.restaurants.deactivate(id);
  }

  @Post(':id/restore')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  restore(
    @Param('id', { schema: uuidSchema }) id: string,
  ): Promise<RestaurantDetails> {
    return this.restaurants.restore(id);
  }

  @Get(':id/menus')
  @Public()
  @ApiZodQuery(listMenusQuerySchema)
  listMenus(
    @Param('id', { schema: uuidSchema }) id: string,
    @Query({ schema: listMenusQuerySchema })
    query: z.infer<typeof listMenusQuerySchema>,
  ): Promise<MenuView[]> {
    return this.menus.list(id, query.includeUnavailable);
  }

  @Post(':id/menus')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @ApiZodBody(createMenuSchema)
  createMenu(
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: createMenuSchema }) body: CreateMenuInput,
  ): Promise<MenuView> {
    return this.menus.create(id, body);
  }

  @Delete(':id/menus/:menuId')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  removeMenu(
    @Param('id', { schema: uuidSchema }) id: string,
    @Param('menuId', { schema: uuidSchema }) menuId: string,
  ): Promise<void> {
    return this.menus.remove(id, menuId);
  }
}
