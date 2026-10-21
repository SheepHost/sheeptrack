import { Module } from '@nestjs/common';
import { ReplayModule } from '../replay/replay.module.js';
import { PublicShareController, ShareLinksController } from './share-links.controller.js';
import { ShareLinksService } from './share-links.service.js';

@Module({ imports: [ReplayModule], controllers: [ShareLinksController, PublicShareController], providers: [ShareLinksService] })
export class ShareLinksModule {}
