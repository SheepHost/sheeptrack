import { Module } from '@nestjs/common';
import { HeatmapsController } from './heatmaps.controller.js';

@Module({ controllers: [HeatmapsController] })
export class HeatmapsModule {}
