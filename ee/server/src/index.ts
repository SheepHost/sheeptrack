// Commercial edition of SheepTrack server (ee/LICENSE). The server loads this file at start-up when it is present
// (apps/server/src/modules/ee-loader.ts); nothing outside ee/ imports it.
// No module ships today: the AI session summaries (key `ai_replay`) were removed and will come back on the Anthropic API.
import type { Edition } from '@sheeptrack/server/modules/ee-loader.js';

export const edition: Edition = {
  apiVersion: 1,
  modules: [],
  provides: [],
};
