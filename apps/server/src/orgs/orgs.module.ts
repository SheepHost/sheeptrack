import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { RetentionModule } from '../retention/retention.module.js';
import { OrgLifecycleController } from './lifecycle.controller.js';
import { OperatorAdminService } from './operator-admin.service.js';
import { OperatorController } from './operator.controller.js';
import { OrgsController } from './orgs.controller.js';
import { SsoController } from './sso.controller.js';

@Module({ imports: [AuthModule, RetentionModule], providers: [OperatorAdminService], controllers:[OrgsController, OrgLifecycleController, SsoController, OperatorController] })
export class OrgsModule {}
