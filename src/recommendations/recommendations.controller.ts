import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser, Public } from '../common/decorators.js';
import { ApiZodQuery } from '../common/zod.js';
import { uuidSchema } from '../restaurants/restaurants.schemas.js';
import {
  type FeedQuery,
  type SimilarQuery,
  feedQuerySchema,
  similarQuerySchema,
} from './recommendations.schemas.js';
import {
  type RecommendationResult,
  RecommendationsService,
} from './recommendations.service.js';

@ApiTags('recommendations')
@Controller()
export class RecommendationsController {
  constructor(private readonly recommendations: RecommendationsService) {}

  /** Personalized dashboard feed. Pass `category` for cuisine recommendations. */
  @Get('recommendations')
  @ApiBearerAuth()
  @ApiZodQuery(feedQuerySchema)
  feed(
    @CurrentUser() user: AuthUser,
    @Query({ schema: feedQuerySchema }) query: FeedQuery,
  ): Promise<RecommendationResult> {
    return this.recommendations.feed(user.id, query);
  }

  @Get('restaurants/:id/similar')
  @Public()
  @ApiZodQuery(similarQuerySchema)
  similar(
    @Param('id', { schema: uuidSchema }) id: string,
    @Query({ schema: similarQuerySchema }) query: SimilarQuery,
  ): Promise<RecommendationResult> {
    return this.recommendations.similar(id, query.k);
  }
}
