import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { config } from '../config.js';

@Injectable()
export class MailerService {
  private readonly log = new Logger('Mailer');
  private readonly transport = config.smtpUrl ? nodemailer.createTransport(config.smtpUrl) : undefined;

  /** Without SMTP_URL the message is logged instead (dev / single-operator installs); the body (token links) only outside production. */
  async send(to: string, subject: string, text: string) {
    if (!this.transport) {
      this.log.log(`[no SMTP_URL] to=${to} subject="${subject}"${process.env.NODE_ENV === 'production' ? '' : `\n${text}`}`);
      return;
    }
    await this.transport.sendMail({ from: config.smtpFrom, to, subject, text });
  }
}
