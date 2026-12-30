import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { RecommendationsModule } from '../recommendations/recommendations.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [TerminusModule, RecommendationsModule],
  controllers: [HealthController],
})
export class HealthModule {}
