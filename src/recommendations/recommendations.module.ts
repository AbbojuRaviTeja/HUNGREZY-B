import { Module } from '@nestjs/common';
import { InteractionsModule } from '../interactions/interactions.module.js';
import { PreferencesModule } from '../preferences/preferences.module.js';
import { MlClient } from './ml.client.js';
import { PopularityService } from './popularity.service.js';
import { RecommendationsController } from './recommendations.controller.js';
import { RecommendationsService } from './recommendations.service.js';

@Module({
  imports: [PreferencesModule, InteractionsModule],
  controllers: [RecommendationsController],
  providers: [RecommendationsService, PopularityService, MlClient],
  exports: [MlClient],
})
export class RecommendationsModule {}
