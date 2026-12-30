import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Public, Roles } from '../common/decorators.js';
import { ApiZodBody } from '../common/zod.js';
import { CategoriesService, type TaxonomyEntry } from './categories.service.js';

const nameSchema = z.object({ name: z.string().trim().min(1).max(60) });
const slugSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .max(60);

@ApiTags('categories')
@Controller()
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get('categories')
  @Public()
  listCategories(): Promise<TaxonomyEntry[]> {
    return this.categories.list('category');
  }

  @Get('cuisines')
  @Public()
  listCuisines(): Promise<TaxonomyEntry[]> {
    return this.categories.list('cuisine');
  }

  @Post('categories')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @ApiZodBody(nameSchema)
  createCategory(
    @Body({ schema: nameSchema }) body: z.infer<typeof nameSchema>,
  ): Promise<TaxonomyEntry> {
    return this.categories.create('category', body.name);
  }

  @Post('cuisines')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @ApiZodBody(nameSchema)
  createCuisine(
    @Body({ schema: nameSchema }) body: z.infer<typeof nameSchema>,
  ): Promise<TaxonomyEntry> {
    return this.categories.create('cuisine', body.name);
  }

  @Delete('categories/:slug')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  removeCategory(
    @Param('slug', { schema: slugSchema }) slug: string,
  ): Promise<void> {
    return this.categories.remove('category', slug);
  }

  @Delete('cuisines/:slug')
  @Roles('ADMIN')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  removeCuisine(
    @Param('slug', { schema: slugSchema }) slug: string,
  ): Promise<void> {
    return this.categories.remove('cuisine', slug);
  }
}
