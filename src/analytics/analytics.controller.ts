import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Roles } from '../common/decorators.js';
import { ApiZodQuery } from '../common/zod.js';
import { type CtrRow, AnalyticsService } from './analytics.service.js';

const windowSchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(7),
});
type Window = z.infer<typeof windowSchema>;

@ApiTags('analytics')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('overview')
  @ApiZodQuery(windowSchema)
  overview(@Query({ schema: windowSchema }) query: Window) {
    return this.analytics.overview(query.days);
  }

  @Get('recommendations/ctr')
  @ApiZodQuery(windowSchema)
  ctr(@Query({ schema: windowSchema }) query: Window): Promise<CtrRow[]> {
    return this.analytics.recommendationCtr(query.days);
  }
}
