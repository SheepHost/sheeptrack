import { Controller, Get, Header } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../auth/decorators.js';
import { config } from '../config.js';
import { siteLinksForLlms } from '../front-office.js';
import { llmsTxt, sdkVersion } from './llms.js';

/** Machine-readable installation guide (llms.txt convention) for coding agents. */
@ApiExcludeController()
@Public()
@Controller()
export class AgentsController {
  // With the marketing site plugged in (FRONT_OFFICE), its pages are listed after the install guide.
  private readonly body = llmsTxt(config.publicUrl, sdkVersion(config.sdkDir)) + (config.frontOffice ? siteLinksForLlms(config.siteDir, config.publicUrl) : '');

  @Get('llms.txt')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600')
  llms() {
    return this.body;
  }
}
