import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OperatorLegalController, OrgDpaController, PublicLegalController } from './legal.controller.js';
import { LegalService } from './legal.service.js';

@Module({ imports: [AuthModule], providers: [LegalService], exports: [LegalService], controllers: [PublicLegalController, OrgDpaController, OperatorLegalController] })
export class LegalModule {}
