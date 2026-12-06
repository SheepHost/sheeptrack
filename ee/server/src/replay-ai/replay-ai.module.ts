import { Global, Module } from '@nestjs/common';
import { SESSION_SUMMARIZER } from '@sheeptrack/server/modules/session-summarizer.js';
import { config } from '@sheeptrack/server/config.js';
import { ReplayModule } from '@sheeptrack/server/replay/replay.module.js';
import { AgentSdkRunner } from './agent-runner.js';
import { ReplayAiController } from './replay-ai.controller.js';
import { AI_RUNNER, AI_RUNNER_FACTORY, ReplayAiService, type RunnerFactory } from './replay-ai.service.js';
import { OrgAiController } from './org-ai.controller.js';

/** No credential = no runner: the routes answer { status: 'not_configured' } and nothing is spawned. */
const runner = () => {
  const c = config.replayAi;
  return c.apiKey || c.oauthToken
    ? new AgentSdkRunner({ model: c.model, effort: c.effort, maxTurns: 1, timeoutMs: c.timeoutMs, apiKey: c.apiKey, oauthToken: c.oauthToken })
    : null;
};
/** A runner on an organization's own key, with the instance settings (model, effort, timeout). */
const factory = (): RunnerFactory => (apiKey) => {
  const c = config.replayAi;
  return new AgentSdkRunner({ model: c.model, effort: c.effort, maxTurns: 1, timeoutMs: c.timeoutMs, apiKey });
};

/** Global: the core (MCP tool `summarize_session`) finds the summarizer by its token without importing this module. */
@Global()
@Module({
  imports: [ReplayModule],
  controllers: [ReplayAiController, OrgAiController],
  providers: [ReplayAiService, { provide: AI_RUNNER, useFactory: runner }, { provide: AI_RUNNER_FACTORY, useFactory: factory },
    { provide: SESSION_SUMMARIZER, useExisting: ReplayAiService }],
  exports: [ReplayAiService, SESSION_SUMMARIZER],
})
export class ReplayAiModule {}
