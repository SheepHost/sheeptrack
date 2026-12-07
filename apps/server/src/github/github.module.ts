import { Module } from '@nestjs/common';
import { SourcemapsModule } from '../sourcemaps/sourcemaps.module.js';
import { GithubController, GithubWebhookController } from './github.controller.js';
import { GithubService } from './github.service.js';

/** Per-project GitHub integration (free, AGPL core): issues both ways, releases as annotations, stack links in the dashboard. */
@Module({ imports: [SourcemapsModule], controllers: [GithubController, GithubWebhookController], providers: [GithubService] })
export class GithubModule {}
