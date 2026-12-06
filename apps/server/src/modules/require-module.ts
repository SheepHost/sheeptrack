import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata, UseGuards, applyDecorators } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TenantContext } from '../core/tenant-context.js';
import { MODULE_GATE, type ModuleGate } from './gate.js';
import type { ModuleKey } from './keys.js';

export const REQUIRED_MODULE = 'st:require-module';

/** Runs after the global AuthGuard (which resolved the organization into TenantContext). */
@Injectable()
export class ModuleGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, @Inject(MODULE_GATE) private readonly gate: ModuleGate) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const key = this.reflector.getAllAndOverride<ModuleKey | undefined>(REQUIRED_MODULE, [ctx.getHandler(), ctx.getClass()]);
    if (!key) return true;
    await this.gate.assert(TenantContext.get()?.orgId ?? null, key);
    return true;
  }
}

/**
 * Premium route: 402 `{ error: 'module_required', module }` unless the organization (hosted) or the instance licence (self-hosted)
 * has the module. On a class or a method. A module of ee/ gets the same guard; the module that provides it is global.
 */
export const RequireModule = (key: ModuleKey) => applyDecorators(SetMetadata(REQUIRED_MODULE, key), UseGuards(ModuleGuard));
