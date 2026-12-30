import { Module } from '@nestjs/common';
import { MenusService } from './menus.service.js';
import { RestaurantsController } from './restaurants.controller.js';
import { RestaurantsRepository } from './restaurants.repository.js';
import { RestaurantsService } from './restaurants.service.js';

@Module({
  controllers: [RestaurantsController],
  providers: [RestaurantsRepository, RestaurantsService, MenusService],
  exports: [RestaurantsRepository, RestaurantsService],
})
export class RestaurantsModule {}
