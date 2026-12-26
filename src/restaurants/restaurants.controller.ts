import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public, Roles } from '../common/decorators.js';
import type { Page } from '../common/pagination.js';
import { ApiZodBody, ApiZodQuery } from '../common/zod.js';
import {
  type CreateRestaurantInput,
  type ListRestaurantsQuery,
  type UpdateRestaurantInput,
  createRestaurantSchema,
  listRestaurantsQuerySchema,
  uuidSchema,
  updateRestaurantSchema,
} from './restaurants.schemas.js';
import {
  type RestaurantDetails,
  type RestaurantSummary,
  RestaurantsService,
} from './restaurants.service.js';

@ApiTags('restaurants')
@Controller('restaurants')
export class RestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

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
}
