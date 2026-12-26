import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators.js';
import { ApiZodBody } from '../common/zod.js';
import {
  type LoginInput,
  type RefreshInput,
  type RegisterInput,
  loginSchema,
  refreshSchema,
  registerSchema,
} from './auth.schemas.js';
import { type AuthResult, AuthService } from './auth.service.js';

// Credential endpoints get a much tighter limit than the global one, to slow
// down password guessing: 5 attempts per minute per client.
const AUTH_LIMIT = { default: { limit: 5, ttl: 60_000 } };

@ApiTags('auth')
@Public()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @Throttle(AUTH_LIMIT)
  @ApiZodBody(registerSchema)
  register(
    @Body({ schema: registerSchema }) body: RegisterInput,
  ): Promise<AuthResult> {
    return this.auth.register(body);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_LIMIT)
  @ApiZodBody(loginSchema)
  login(@Body({ schema: loginSchema }) body: LoginInput): Promise<AuthResult> {
    return this.auth.login(body);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiZodBody(refreshSchema)
  refresh(
    @Body({ schema: refreshSchema }) body: RefreshInput,
  ): Promise<AuthResult> {
    return this.auth.refresh(body.refreshToken);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiZodBody(refreshSchema)
  logout(@Body({ schema: refreshSchema }) body: RefreshInput): Promise<void> {
    return this.auth.logout(body.refreshToken);
  }
}
