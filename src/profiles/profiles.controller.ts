import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { type AuthUser, CurrentUser, Public } from '../common/decorators.js';
import { ApiZodBody } from '../common/zod.js';
import {
  type UpdateMyProfileInput,
  updateMyProfileSchema,
} from './profiles.schemas.js';
import {
  type MyProfile,
  type PublicProfile,
  ProfilesService,
} from './profiles.service.js';

@ApiTags('profiles')
@Controller()
export class ProfilesController {
  constructor(private readonly profiles: ProfilesService) {}

  @Get('users/me/profile')
  @ApiBearerAuth()
  getMine(@CurrentUser() user: AuthUser): Promise<MyProfile> {
    return this.profiles.getMine(user.id);
  }

  @Patch('users/me/profile')
  @ApiBearerAuth()
  @ApiZodBody(updateMyProfileSchema)
  updateMine(
    @CurrentUser() user: AuthUser,
    @Body({ schema: updateMyProfileSchema }) body: UpdateMyProfileInput,
  ): Promise<MyProfile> {
    return this.profiles.updateMine(user.id, body);
  }

  @Get('profiles/:userId')
  @Public()
  getPublic(
    @Param('userId', { schema: z.uuid() }) userId: string,
  ): Promise<PublicProfile> {
    return this.profiles.getPublic(userId);
  }
}
