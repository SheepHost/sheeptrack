import { Module } from '@nestjs/common';
import { ExtendedReplayController } from './extended-replay.controller.js';

/** Route of the `extended_replay` module. The retention job that honours the setting lives in the core (apps/server/src/retention). */
@Module({ controllers: [ExtendedReplayController] })
export class ExtendedReplayModule {}
