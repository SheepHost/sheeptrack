import { Injectable, effect, inject } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { RouterStateSnapshot, TitleStrategy } from '@angular/router';
import { I18n } from './i18n';

export const APP_NAME = 'SheepTrack';

/**
 * Browser tab title: `<page> · SheepTrack`. A route's `title` is an i18n key (deepest route with a title wins, so a child
 * inherits its parent's); the title is rebuilt when the language changes. A route without title, or with a key the dictionary
 * does not know, shows the bare app name instead of a raw key.
 */
@Injectable({ providedIn: 'root' })
export class AppTitleStrategy extends TitleStrategy {
  private readonly i18n = inject(I18n);
  private readonly title = inject(Title);
  private key: string | undefined;

  constructor() {
    super();
    effect(() => { this.i18n.lang(); this.render(); }); // reading the language signal is what re-runs this on a switch
  }

  override updateTitle(snapshot: RouterStateSnapshot): void {
    this.key = this.buildTitle(snapshot);
    this.render();
  }

  private render(): void {
    const label = this.key ? this.i18n.t(this.key) : '';
    this.title.setTitle(label && label !== this.key ? `${label} · ${APP_NAME}` : APP_NAME);
  }
}
