// Commercial edition of SheepTrack server (ee/LICENSE). The server loads this file at start-up when it is present
// (apps/server/src/modules/ee-loader.ts); nothing outside ee/ imports it.
import type { Edition } from '@sheeptrack/server/modules/ee-loader.js';
import { AlertsModule } from './alerts/alerts.module.js';
import { AuditAdvancedModule } from './audit-advanced/audit-advanced.module.js';
import { CustomDomainModule } from './custom-domain/custom-domain.module.js';
import { CustomRolesModule } from './custom-roles/custom-roles.module.js';
import { ExtendedReplayModule } from './extended-replay/extended-replay.module.js';
import { LiveReplayModule } from './live-replay/live-replay.module.js';
import { ReplayAiModule } from './replay-ai/replay-ai.module.js';
import { S3ExportModule } from './s3-export/s3-export.module.js';
import { ScheduledReportsModule } from './scheduled-reports/scheduled-reports.module.js';
import { ScimModule } from './scim/scim.module.js';
import { SsoModule } from './sso/sso.module.js';

export const edition: Edition = {
  apiVersion: 1,
  modules: [AlertsModule, AuditAdvancedModule, CustomDomainModule, CustomRolesModule, ExtendedReplayModule, LiveReplayModule, ReplayAiModule, S3ExportModule, ScheduledReportsModule, ScimModule, SsoModule],
  provides: ['ai_replay', 'alerts', 'audit_log_advanced', 'custom_domain', 'custom_roles', 'extended_replay', 'live_replay', 's3_export', 'scheduled_reports', 'scim', 'sso'],
};
