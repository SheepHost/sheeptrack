import { Module } from '@nestjs/common';
import { LiveReplayController } from './live-replay.controller.js';
import { LiveReplayService } from './live-replay.service.js';

/** `live_replay` module: follow a visit while it happens. What makes a visit live is in the core (apps/server/src/replay/live.ts), for the badge of the list. */
@Module({ controllers: [LiveReplayController], providers: [LiveReplayService] })
export class LiveReplayModule {}
