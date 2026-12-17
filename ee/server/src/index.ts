// Commercial edition of SheepTrack server (ee/LICENSE). The server loads this file at start-up when it is present
// (apps/server/src/modules/ee-loader.ts); nothing outside ee/ imports it.
import type { Edition } from '@sheeptrack/server/modules/ee-loader.js';
import { AuditAdvancedModule } from './audit-advanced/audit-advanced.module.js';
import { ExtendedReplayModule } from './extended-replay/extended-replay.module.js';
import { ReplayAiModule } from './replay-ai/replay-ai.module.js';
import { S3ExportModule } from './s3-export/s3-export.module.js';
import { SsoModule } from './sso/sso.module.js';

export const edition: Edition = {
  apiVersion: 1,
  modules: [AuditAdvancedModule, ExtendedReplayModule, ReplayAiModule, S3ExportModule, SsoModule],
  provides: ['ai_replay', 'audit_log_advanced', 'extended_replay', 's3_export', 'sso'],
};
