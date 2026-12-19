import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { config } from '../config.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { OidcService } from './oidc.service.js';
import { Restrictions } from './restrictions.service.js';

@Module({
  imports: [JwtModule.register({ secret: config.jwtSecret, signOptions: { algorithm: 'HS256' }, verifyOptions: { algorithms: ['HS256'] } })],
  controllers: [AuthController],
  providers: [AuthService, OidcService, Restrictions, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [AuthService, OidcService, Restrictions],
})
export class AuthModule {}
