import { Module } from '@nestjs/common';
import { config } from '../config.js';
import { ReplayModule } from '../replay/replay.module.js';
import { AgentSdkRunner } from './agent-runner.js';
import { ReplayAiController } from './replay-ai.controller.js';
import { AI_RUNNER, ReplayAiService } from './replay-ai.service.js';

/** No credential = no runner: the routes answer { status: 'not_configured' } and nothing is spawned. */
const runner = () => {
  const c = config.replayAi;
  return c.apiKey || c.oauthToken
    ? new AgentSdkRunner({ model: c.model, effort: c.effort, maxTurns: 1, timeoutMs: c.timeoutMs, apiKey: c.apiKey, oauthToken: c.oauthToken })
    : null;
};

@Module({
  imports: [ReplayModule],
  controllers: [ReplayAiController],
  providers: [ReplayAiService, { provide: AI_RUNNER, useFactory: runner }],
  exports: [ReplayAiService],
})
export class ReplayAiModule {}
