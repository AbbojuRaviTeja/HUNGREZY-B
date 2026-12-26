import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../common/decorators.js';
import { ApiZodBody } from '../common/zod.js';
import {
  type PreferencesInput,
  preferencesSchema,
} from './preferences.schemas.js';
import { PreferencesService } from './preferences.service.js';

@ApiTags('preferences')
@ApiBearerAuth()
@Controller('users/me/preferences')
export class PreferencesController {
  constructor(private readonly preferences: PreferencesService) {}

  @Get()
  get(@CurrentUser() user: AuthUser) {
    return this.preferences.get(user.id);
  }

  @Put()
  @ApiZodBody(preferencesSchema)
  replace(
    @CurrentUser() user: AuthUser,
    @Body({ schema: preferencesSchema }) body: PreferencesInput,
  ) {
    return this.preferences.replace(user.id, body);
  }
}
