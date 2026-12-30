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
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser, Public } from '../common/decorators.js';
import type { Page } from '../common/pagination.js';
import { ApiZodBody, ApiZodQuery } from '../common/zod.js';
import { uuidSchema } from '../restaurants/restaurants.schemas.js';
import {
  type CreateReviewInput,
  type ListReviewsQuery,
  type RateInput,
  type UpdateReviewInput,
  createReviewSchema,
  listReviewsQuerySchema,
  rateSchema,
  updateReviewSchema,
} from './reviews.schemas.js';
import { type ReviewView, ReviewsService } from './reviews.service.js';

@ApiTags('reviews')
@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('restaurants/:id/reviews')
  @Public()
  @ApiZodQuery(listReviewsQuerySchema)
  listForRestaurant(
    @Param('id', { schema: uuidSchema }) restaurantId: string,
    @Query({ schema: listReviewsQuerySchema }) query: ListReviewsQuery,
  ): Promise<Page<ReviewView>> {
    return this.reviews.listForRestaurant(restaurantId, query);
  }

  @Post('restaurants/:id/reviews')
  @ApiBearerAuth()
  @ApiZodBody(createReviewSchema)
  create(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidSchema }) restaurantId: string,
    @Body({ schema: createReviewSchema }) body: CreateReviewInput,
  ): Promise<ReviewView> {
    return this.reviews.create(user, restaurantId, body);
  }

  /** Submit or change a star rating (creates a review without text if needed). */
  @Put('restaurants/:id/rating')
  @ApiBearerAuth()
  @ApiZodBody(rateSchema)
  rate(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidSchema }) restaurantId: string,
    @Body({ schema: rateSchema }) body: RateInput,
  ): Promise<ReviewView> {
    return this.reviews.rate(user, restaurantId, body);
  }

  @Get('users/me/reviews')
  @ApiBearerAuth()
  @ApiZodQuery(listReviewsQuerySchema)
  listMine(
    @CurrentUser() user: AuthUser,
    @Query({ schema: listReviewsQuerySchema }) query: ListReviewsQuery,
  ): Promise<Page<ReviewView>> {
    return this.reviews.listForUser(user.id, query);
  }

  @Patch('reviews/:id')
  @ApiBearerAuth()
  @ApiZodBody(updateReviewSchema)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidSchema }) reviewId: string,
    @Body({ schema: updateReviewSchema }) body: UpdateReviewInput,
  ): Promise<ReviewView> {
    return this.reviews.update(user, reviewId, body);
  }

  @Delete('reviews/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuidSchema }) reviewId: string,
  ): Promise<void> {
    return this.reviews.remove(user, reviewId);
  }
}
