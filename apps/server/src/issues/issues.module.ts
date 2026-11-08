import { Module } from '@nestjs/common';
import { SourcemapsModule } from '../sourcemaps/sourcemaps.module.js';
import { IssuesController } from './issues.controller.js';
import { IssuesService } from './issues.service.js';

@Module({ imports: [SourcemapsModule], controllers: [IssuesController], providers: [IssuesService], exports: [IssuesService] })
export class IssuesModule {}
