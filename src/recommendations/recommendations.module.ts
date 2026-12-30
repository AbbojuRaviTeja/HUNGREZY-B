import { Module } from '@nestjs/common';
import { InteractionsModule } from '../interactions/interactions.module.js';
import { PreferencesModule } from '../preferences/preferences.module.js';
import { RestaurantsModule } from '../restaurants/restaurants.module.js';
import { MlClient } from './ml.client.js';
import { PopularityService } from './popularity.service.js';
import { RecommendationLogRepository } from './recommendation-log.repository.js';
import { RecommendationsController } from './recommendations.controller.js';
import { RecommendationsService } from './recommendations.service.js';

@Module({
  imports: [PreferencesModule, InteractionsModule, RestaurantsModule],
  controllers: [RecommendationsController],
  providers: [
    RecommendationsService,
    RecommendationLogRepository,
    PopularityService,
    MlClient,
  ],
  exports: [MlClient, RecommendationsService],
})
export class RecommendationsModule {}
