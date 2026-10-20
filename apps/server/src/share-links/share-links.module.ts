import { Module } from '@nestjs/common';
import { ShareLinksController } from './share-links.controller.js';

@Module({ controllers: [ShareLinksController] })
export class ShareLinksModule {}
