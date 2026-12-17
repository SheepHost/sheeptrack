import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { config, secureCookies } from '../config.js';
import { maskEmail } from './redact.js';

/** What a message can carry besides its text: an HTML part and extra headers (`List-Unsubscribe` for reports). */
export interface MailExtras { html?: string; headers?: Record<string, string> }

@Injectable()
export class MailerService {
  private readonly log = new Logger('Mailer');
  private readonly transport = config.smtpUrl ? nodemailer.createTransport(config.smtpUrl) : undefined;

  /** Without SMTP_URL the subject is logged with a masked recipient (dev / single-operator installs); the body (token links) only on a plain-http PUBLIC_URL, never on an https instance. */
  async send(to: string, subject: string, text: string, extras: MailExtras = {}) {
    if (!this.transport) {
      this.log.log(`[no SMTP_URL] to=${maskEmail(to)} subject="${subject}"${secureCookies ? '' : `\n${text}`}`);
      return;
    }
    await this.transport.sendMail({ from: config.smtpFrom, to, subject, text, html: extras.html, headers: extras.headers });
  }
}
