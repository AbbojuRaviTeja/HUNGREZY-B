import { Module } from '@nestjs/common';
import { RecommendationsModule } from '../recommendations/recommendations.module.js';
import { AdminController } from './admin.controller.js';

@Module({
  imports: [RecommendationsModule],
  controllers: [AdminController],
})
export class AdminModule {}
