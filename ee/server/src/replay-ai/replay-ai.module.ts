import { Global, Module } from '@nestjs/common';
import { SESSION_SUMMARIZER } from '@sheeptrack/server/modules/session-summarizer.js';
import { config } from '@sheeptrack/server/config.js';
import { ReplayModule } from '@sheeptrack/server/replay/replay.module.js';
import { AnthropicRunner } from './anthropic-runner.js';
import { OperatorAiController } from './operator-ai.controller.js';
import { OrgAiUsageController, ReplayAiController } from './replay-ai.controller.js';
import { AI_RUNNER, ReplayAiService } from './replay-ai.service.js';

/** No key = no runner: the routes answer { status: 'not_configured' } and no call is made. */
const runner = () => {
  const c = config.replayAi;
  return c.apiKey ? new AnthropicRunner({ apiKey: c.apiKey, baseURL: c.baseUrl }) : null;
};

/** `ai_replay` module. Global: the core (MCP tool `summarize_session`) finds the summarizer by its token without importing this module. */
@Global()
@Module({
  imports: [ReplayModule],
  controllers: [ReplayAiController, OrgAiUsageController, OperatorAiController],
  providers: [ReplayAiService, { provide: AI_RUNNER, useFactory: runner }, { provide: SESSION_SUMMARIZER, useExisting: ReplayAiService }],
  exports: [ReplayAiService, SESSION_SUMMARIZER],
})
export class ReplayAiModule {}
