import { Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { Public } from '@sheeptrack/server/auth/decorators.js';
import { RateLimiter } from '@sheeptrack/server/core/rate-limiter.js';
import { translator, type Lang, type TextKey } from './i18n.js';
import { esc } from './render.js';
import { ScheduledReportsService } from './scheduled-reports.service.js';
import { verifyExternalUnsubscribe, verifyUnsubscribe } from './token.js';

/** The part of Express's request and response used here (ee/ does not depend on Express types). */
export interface Request { ip?: string }
export interface Response {
  status(code: number): Response; setHeader(name: string, value: string): Response; type(t: string): Response; send(body: string): Response;
}

export const page = (lang: Lang, title: string, body: string) => `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title></head>
<body style="margin:0;background:#f4f6f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111111;">
<main style="max-width:30rem;margin:12vh auto;padding:1.5rem;background:#ffffff;border:1px solid #e3e7ea;border-radius:12px;">
<h1 style="margin:0 0 .75rem;font-size:1.25rem;">${esc(title)}</h1>${body}</main></body></html>`;

/**
 * Unsubscribe link of a report e-mail. No session: the signed token (which names the schedule and the person) is the proof.
 * GET only shows a button, because mail scanners and link previewers open every link of a message, and that must not unsubscribe anyone.
 * POST does it: the button, and the mail client's own "unsubscribe" (RFC 8058 one-click, sent for the List-Unsubscribe header). Idempotent.
 */
@ApiTags('dashboards')
@Controller('api/v1/report-unsubscribe')
export class UnsubscribeController {
  private readonly limit = new RateLimiter();
  constructor(private readonly svc: ScheduledReportsService) {}

  private send(res: Response, status: number, html: string) {
    res.status(status).setHeader('Cache-Control', 'no-store').setHeader('Referrer-Policy', 'no-referrer').setHeader('X-Robots-Tag', 'noindex').type('html').send(html);
  }
  private invalid(res: Response) { this.send(res, 404, page('en', translator('en')('unsub.title'), `<p>${esc(translator('en')('unsub.invalid'))} / ${esc(translator('fr')('unsub.invalid'))}</p>`)); }
  private tooMany(req: Request) { return this.limit.take(`unsub:${req.ip}`, 1, 20); }

  /** A member's link or the link of someone outside the organization (their own token version); `apply` unsubscribes, otherwise only reads. */
  private async lookup(token: string, apply: boolean) {
    const m = verifyUnsubscribe(token);
    if (m) return apply ? this.svc.unsubscribe(m.orgId, m.scheduleId, m.userId) : this.svc.unsubscribeInfo(m.orgId, m.scheduleId, m.userId);
    const x = verifyExternalUnsubscribe(token);
    if (x) return apply ? this.svc.externalUnsubscribe(x.orgId, x.scheduleId, x.recipientId) : this.svc.externalUnsubscribeInfo(x.orgId, x.scheduleId, x.recipientId);
    return null;
  }

  @Public()
  @ApiExcludeEndpoint()
  @Get()
  async confirm(@Query('token') token: string, @Req() req: Request, @Res() res: Response) {
    if (this.tooMany(req)) return this.send(res, 429, page('en', 'Too many requests', '<p>Try again in a moment.</p>'));
    const info = await this.lookup(token, false);
    if (!info) return this.invalid(res);
    const t = translator(info.lang);
    const action = `?token=${encodeURIComponent(token)}`;
    const body = info.already
      ? `<p>${esc(t('unsub.already', { dashboard: info.dashboard }))}</p>`
      : `<p>${esc(t('unsub.ask', { dashboard: info.dashboard }))}</p><form method="post" action="${esc(action)}"><button type="submit" style="padding:.7rem 1.25rem;border:0;border-radius:8px;background:#007C80;color:#ffffff;font-size:1rem;font-weight:600;cursor:pointer;">${esc(t('unsub.button'))}</button></form>`;
    this.send(res, 200, page(info.lang, t('unsub.title'), body));
  }

  @Public()
  @ApiExcludeEndpoint()
  @Post()
  @HttpCode(200)
  async unsubscribe(@Query('token') token: string, @Req() req: Request, @Res() res: Response) {
    if (this.tooMany(req)) return this.send(res, 429, page('en', 'Too many requests', '<p>Try again in a moment.</p>'));
    const info = await this.lookup(token, true);
    if (!info) return this.invalid(res);
    const t = translator(info.lang);
    const key: TextKey = info.already ? 'unsub.already' : 'unsub.done';
    this.send(res, 200, page(info.lang, t('unsub.title'), `<p>${esc(t(key, { dashboard: info.dashboard }))}</p>`));
  }
}
