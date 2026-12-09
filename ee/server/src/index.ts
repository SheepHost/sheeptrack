// Commercial edition of SheepTrack server (ee/LICENSE). The server loads this file at start-up when it is present
// (apps/server/src/modules/ee-loader.ts); nothing outside ee/ imports it.
import type { Edition } from '@sheeptrack/server/modules/ee-loader.js';
import { ReplayAiModule } from './replay-ai/replay-ai.module.js';
import { SsoModule } from './sso/sso.module.js';

export const edition: Edition = {
  apiVersion: 1,
  modules: [ReplayAiModule, SsoModule],
  provides: ['ai_replay', 'sso'],
};
