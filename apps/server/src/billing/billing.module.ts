import { Global, Module } from '@nestjs/common';
import { BillingController } from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { CreditsService } from './credits.service.js';
import { EntitlementsService } from './entitlements.service.js';
import { QuotaAlertsService } from './quota-alerts.service.js';

/** Global: ingestion, projects and the premium modules ask EntitlementsService for limits and `hasModule`. */
@Global()
@Module({ controllers: [BillingController], providers: [BillingService, EntitlementsService, QuotaAlertsService, CreditsService], exports: [BillingService, EntitlementsService, CreditsService] })
export class BillingModule {}
