import { Injectable, effect, inject, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from './api';
import { Auth } from './auth';
import { Settings, type Lang } from './settings';

/**
 * Tells the server the language this person uses, so the e-mails it sends them (alerts...) come in that language. Runs once per change:
 * when someone signs in and the server holds another language (or none), and whenever they pick a language in the preferences. A refusal
 * (support session, offline) is not retried in a loop: the next change of language tries again.
 */
@Injectable({ providedIn: 'root' })
export class LanguageSync {
  private readonly auth = inject(Auth);
  private readonly api = inject(AuthApi);
  private readonly settings = inject(Settings);
  private tried: { userId: string; lang: Lang } | null = null;

  constructor() {
    effect(() => {
      const user = this.auth.user();
      const lang = this.settings.value().lang;
      if (!user || this.auth.language() === lang || (this.tried?.userId === user.id && this.tried.lang === lang)) return;
      untracked(() => void this.push(user.id, lang));
    });
  }

  private async push(userId: string, lang: Lang): Promise<void> {
    this.tried = { userId, lang };
    try {
      await firstValueFrom(this.api.setLanguage(lang));
      if (this.auth.user()?.id === userId) this.auth.setLanguage(lang);
    } catch { /* kept in `tried`: no loop */ }
  }
}
