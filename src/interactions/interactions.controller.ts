import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser, CurrentUser } from '../common/decorators.js';
import { ApiZodBody } from '../common/zod.js';
import {
  type RecordInteractionsInput,
  recordInteractionsSchema,
} from './interactions.schemas.js';
import {
  type IngestResult,
  InteractionsService,
} from './interactions.service.js';

@ApiTags('interactions')
@ApiBearerAuth()
@Controller('interactions')
export class InteractionsController {
  constructor(private readonly interactions: InteractionsService) {}

  /**
   * Track impressions, views, clicks, visits, shares and dismissals (up to 100
   * per call). Safe to retry: events already stored are counted as duplicates.
   */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiZodBody(recordInteractionsSchema)
  record(
    @CurrentUser() user: AuthUser,
    @Body({ schema: recordInteractionsSchema }) body: RecordInteractionsInput,
  ): Promise<IngestResult> {
    return this.interactions.record(user.id, body);
  }
}
