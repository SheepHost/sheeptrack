import { Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { Public } from '@sheeptrack/server/auth/decorators.js';
import { RateLimiter } from '@sheeptrack/server/core/rate-limiter.js';
import { translator } from './i18n.js';
import { esc } from './render.js';
import { ScheduledReportsService, type ConfirmInfo } from './scheduled-reports.service.js';
import { page, type Request, type Response } from './unsubscribe.controller.js';

/**
 * Confirmation link sent to an address outside the organization (#198). No session: the token from the mail is the proof.
 * GET only shows who invites and to what report (never a figure) with a button, because mail scanners open every link of a message and
 * that must not subscribe anyone. POST confirms, once: a used, expired or replaced token changes nothing.
 */
@ApiTags('dashboards')
@Controller('api/v1/report-confirm')
export class ConfirmController {
  private readonly limit = new RateLimiter();
  constructor(private readonly svc: ScheduledReportsService) {}

  private send(res: Response, status: number, html: string) {
    res.status(status).setHeader('Cache-Control', 'no-store').setHeader('Referrer-Policy', 'no-referrer').setHeader('X-Robots-Tag', 'noindex').type('html').send(html);
  }
  private tooMany(req: Request, res: Response): boolean {
    if (!this.limit.take(`confirm:${req.ip}`, 1, 20)) return false;
    this.send(res, 429, page('en', 'Too many requests', '<p>Try again in a moment.</p>'));
    return true;
  }
  /** Unknown and unusable links read the same, in both languages: the page tells nothing about the address. */
  private invalid(res: Response) {
    this.send(res, 404, page('en', translator('en')('confirm.title'), `<p>${esc(translator('en')('confirm.invalid'))} / ${esc(translator('fr')('confirm.invalid'))}</p>`));
  }
  private vars(i: ConfirmInfo) {
    const t = translator(i.lang);
    return { inviter: i.inviter, org: i.org, dashboard: i.dashboard, frequency: t(i.frequency === 'monthly' ? 'invite.monthly' : 'invite.weekly') };
  }

  @Public()
  @ApiExcludeEndpoint()
  @Get()
  async show(@Query('token') token: string, @Req() req: Request, @Res() res: Response) {
    if (this.tooMany(req, res)) return;
    const i = await this.svc.confirmInfo(token);
    if (!i || i.state === 'invalid') return this.invalid(res);
    const t = translator(i.lang);
    if (i.state === 'expired') return this.send(res, 410, page(i.lang, t('confirm.title'), `<p>${esc(t('confirm.expired'))}</p>`));
    if (i.state === 'confirmed') return this.send(res, 200, page(i.lang, t('confirm.doneTitle'), `<p>${esc(t('confirm.already'))}</p>`));
    const action = `?token=${encodeURIComponent(token)}`;
    const body = `<p>${esc(t('confirm.ask', this.vars(i)))}</p><p>${esc(t('invite.personal'))}</p><form method="post" action="${esc(action)}"><button type="submit" style="padding:.7rem 1.25rem;border:0;border-radius:8px;background:#007C80;color:#ffffff;font-size:1rem;font-weight:600;cursor:pointer;">${esc(t('confirm.button'))}</button></form>`;
    this.send(res, 200, page(i.lang, t('confirm.title'), body));
  }

  @Public()
  @ApiExcludeEndpoint()
  @Post()
  @HttpCode(200)
  async confirm(@Query('token') token: string, @Req() req: Request, @Res() res: Response) {
    if (this.tooMany(req, res)) return;
    const i = await this.svc.confirm(token);
    if (!i || i.state === 'invalid') return this.invalid(res);
    const t = translator(i.lang);
    if (i.state === 'expired') return this.send(res, 410, page(i.lang, t('confirm.title'), `<p>${esc(t('confirm.expired'))}</p>`));
    const text = i.state === 'done' ? t('confirm.done', this.vars(i)) : t('confirm.already');
    this.send(res, 200, page(i.lang, t('confirm.doneTitle'), `<p>${esc(text)}</p>`));
  }
}
