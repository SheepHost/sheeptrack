import { Controller, Get, Header, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/decorators.js';
import { config } from '../config.js';
import { compressible } from '../core/compress.js';
import { cachedSiteLinks } from '../front-office.js';
import { llmsTxt, sdkVersion } from './llms.js';

/** Machine-readable installation guide (llms.txt convention) for coding agents. */
@ApiExcludeController()
@Public()
@Controller()
export class AgentsController {
  private readonly guide = llmsTxt(config.publicUrl, sdkVersion(config.sdkDir));
  // With the marketing site plugged in (FRONT_OFFICE), its pages are listed after the install guide.
  private readonly siteLinks = config.frontOffice ? cachedSiteLinks(config.siteDir, config.publicUrl) : () => '';

  @Get('llms.txt')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600')
  llms(@Res({ passthrough: true }) res: Response) {
    compressible(res);
    return this.guide + this.siteLinks();
  }
}
