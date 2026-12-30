import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { type AuthUser, CurrentUser, Public } from '../common/decorators.js';
import type { Page } from '../common/pagination.js';
import { ApiZodBody, ApiZodQuery } from '../common/zod.js';
import { uuidSchema } from '../restaurants/restaurants.schemas.js';
import {
  type FeedQuery,
  type FeedbackInput,
  type HistoryQuery,
  type SimilarQuery,
  feedQuerySchema,
  feedbackSchema,
  historyQuerySchema,
  similarQuerySchema,
} from './recommendations.schemas.js';
import {
  type HistoryEntry,
  type RecommendationResult,
  RecommendationsService,
} from './recommendations.service.js';

@ApiTags('recommendations')
@Controller()
export class RecommendationsController {
  constructor(private readonly recommendations: RecommendationsService) {}

  /** Personalized feed. Pass `category` (a cuisine name) for cuisine recommendations. */
  @Get('recommendations')
  @ApiBearerAuth()
  @ApiZodQuery(feedQuerySchema)
  feed(
    @CurrentUser() user: AuthUser,
    @Query({ schema: feedQuerySchema }) query: FeedQuery,
  ): Promise<RecommendationResult> {
    return this.recommendations.feed(user.id, query);
  }

  /** The user's past recommendation lists with what was seen and their feedback. */
  @Get('recommendations/history')
  @ApiBearerAuth()
  @ApiZodQuery(historyQuerySchema)
  history(
    @CurrentUser() user: AuthUser,
    @Query({ schema: historyQuerySchema }) query: HistoryQuery,
  ): Promise<Page<HistoryEntry>> {
    return this.recommendations.history(user.id, query);
  }

  /** Feedback on one item of a list. Sending it again replaces the answer. */
  @Post('recommendations/:requestId/feedback')
  @ApiBearerAuth()
  @ApiZodBody(feedbackSchema)
  feedback(
    @CurrentUser() user: AuthUser,
    @Param('requestId', { schema: z.uuid() }) requestId: string,
    @Body({ schema: feedbackSchema }) body: FeedbackInput,
  ) {
    return this.recommendations.feedback(user.id, requestId, body);
  }

  /** Public; when a valid token is sent the list is attributed to the user. */
  @Get('restaurants/:id/similar')
  @Public()
  @ApiZodQuery(similarQuerySchema)
  similar(
    @CurrentUser() user: AuthUser | undefined,
    @Param('id', { schema: uuidSchema }) id: string,
    @Query({ schema: similarQuerySchema }) query: SimilarQuery,
  ): Promise<RecommendationResult> {
    return this.recommendations.similar(id, query.k, user?.id ?? null);
  }
}
