import { Controller, Get, Global, Inject, Module, Optional, type OnModuleInit, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { MinRole, NoCapability } from '../auth/decorators.js';
import { config } from '../config.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { DefaultModuleGate, LicenseService, MODULE_GATE, type ModuleGate } from './gate.js';
import { MODULE_INFO, MODULE_KEYS, type ModuleKey } from './keys.js';
import { ModuleGuard } from './require-module.js';

/** Instance licence: SHEEPTRACK_LICENSE_KEY, bound to the host of PUBLIC_URL. */
const LICENSE = Symbol('LICENSE');

/** What the dashboard needs to show locks and upgrade prompts: which modules this organization has, and the licence state. */
@ApiTags('modules')
@Controller('api/v1/organizations/:orgId/modules')
export class ModulesController {
  constructor(@Inject(MODULE_GATE) private readonly gate: ModuleGate, @Inject(LICENSE) private readonly license: LicenseService) {}

  @NoCapability()
  @MinRole('viewer')
  @Get()
  async list(@Param('orgId') orgId: string) {
    const modules = Object.fromEntries(await Promise.all(MODULE_KEYS.map(async (k): Promise<[ModuleKey, boolean]> => [k, await this.gate.has(orgId, k)])));
    const v = this.license.view();
    return {
      modules, info: MODULE_INFO,
      // Licence details are the operator's business: members only learn whether it is healthy.
      license: v.status === 'absent' ? null : { status: v.status, expiresAt: 'expiresAt' in v ? v.expiresAt : null },
    };
  }
}

@Global()
@Module({
  controllers: [ModulesController],
  providers: [
    { provide: LICENSE, useFactory: () => new LicenseService({ token: process.env.SHEEPTRACK_LICENSE_KEY, instance: new URL(config.publicUrl).hostname }) },
    {
      provide: MODULE_GATE,
      useFactory: (license: LicenseService, entitlements: EntitlementsService) => new DefaultModuleGate(license, entitlements),
      inject: [LICENSE, EntitlementsService],
    },
    ModuleGuard,
  ],
  exports: [MODULE_GATE, ModuleGuard, LICENSE],
})
export class ModulesModule implements OnModuleInit {
  constructor(@Optional() @Inject(MODULE_GATE) private readonly gate?: DefaultModuleGate) {}

  onModuleInit() { this.gate?.describe?.(); }
}
