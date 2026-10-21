import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { RetentionModule } from '../retention/retention.module.js';
import { OrgLifecycleController } from './lifecycle.controller.js';
import { OperatorController } from './operator.controller.js';
import { OrgsController } from './orgs.controller.js';
import { SsoController } from './sso.controller.js';

@Module({ imports: [AuthModule, RetentionModule], controllers: [OrgsController, OrgLifecycleController, SsoController, OperatorController] })
export class OrgsModule {}
