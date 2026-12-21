import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, ConfirmSheet, Input, Skeleton, Toasts, Toggle } from '../../ui';
import { GithubSettings, GithubSettingsInput, SettingsApi } from './settings.api';
import { githubError, parseNumber, parseRepo } from './settings.logic';

/** Readable reason the server gave (GitHub's refusal, a validation message), else a generic one. */
function reason(t: (key: string) => string, e: unknown): string {
  const m = e instanceof HttpErrorResponse ? (e.error as { message?: unknown } | null)?.message : null;
  return Array.isArray(m) ? m.map((x) => githubError(t, String(x))).join(' ') : typeof m === 'string' && m ? githubError(t, m) : t('settings.saveFailed');
}

/** "GitHub" section of Settings > Project (admins only: it shows the webhook secret). Saved on its own, like the retention section. */
@Component({
  selector: 'st-settings-github',
  imports: [Badge, Button, ConfirmSheet, Input, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="gh-title">
      <header class="head">
        <div class="stack tight"><h2 id="gh-title">{{ t('github.title') }}</h2><p class="muted small">{{ t('github.hint') }}</p></div>
        @if (s()?.repo) { <st-badge tone="success">{{ t('github.connected') }}</st-badge> }
      </header>
      @if (loadError()) {
        <p class="err" role="alert">{{ t('github.loadFailed') }} <button st-button size="sm" type="button" (click)="load()">{{ t('offline.retry') }}</button></p>
      } @else {
        <st-skeleton [loading]="!s()" [lines]="4">
          @if (s(); as s) {
            @if (s.repo) {
              <div class="status stack tight">
                <p class="row tight wrap">
                  <a [href]="s.htmlUrl" target="_blank" rel="noopener noreferrer"><strong>{{ s.repo }}</strong></a>
                  <st-badge>{{ t(s.private ? 'github.private' : 'github.public') }}</st-badge>
                  <span class="muted small">{{ t('github.tokenEnds', { hint: s.tokenHint ?? '' }) }}</span>
                </p>
                @if (!s.private) { <p class="warn small">{{ t('github.publicWarning') }}</p> }
                @if (s.lastError) { <p class="err small" role="alert">{{ ghError(t, s.lastError) }}</p> }
                @if (paused(); as until) { <p class="muted small">{{ t('github.pausedUntil', { date: i18n.date(until) }) }}</p> }
              </div>
            }
            <form class="stack" (submit)="save($event)" novalidate>
              <div class="grid2">
                <st-input [label]="t('github.repo')" placeholder="owner/repo" [(value)]="repo" [error]="repoError()" [required]="true" />
                <st-input [label]="t('github.token')" type="password" autocomplete="new-password" [placeholder]="s.repo && !needsToken() ? t('github.tokenKeep') : 'github_pat_…'"
                  [(value)]="token" [error]="tokenError()" [required]="needsToken()" />
              </div>
              <p class="muted small">{{ t('github.tokenHelp') }}</p>
              <div class="grid2">
                <st-input [label]="t('github.sourceRoot')" placeholder="web/" [(value)]="sourceRoot" />
                <st-input [label]="t('github.tagPrefix')" placeholder="v" [(value)]="tagPrefix" />
              </div>
              <p class="muted small">{{ t('github.linksHelp') }}</p>
              <label class="row tight"><st-toggle [label]="t('github.auto')" [(checked)]="autoIssues" /> {{ t('github.auto') }}</label>
              @if (autoIssues()) {
                <st-input [label]="t('github.threshold')" inputmode="numeric" [(value)]="threshold" [error]="thresholdError()" />
                <p class="muted small">{{ t('github.autoHelp') }}</p>
              }
              @if (formError()) { <p class="err small" role="alert">{{ formError() }}</p> }
              <div class="row bar">
                @if (s.repo) { <button st-button variant="ghost" type="button" [disabled]="busy()" (click)="unlinking.set(true)">{{ t('github.disconnect') }}</button> }
                <button st-button variant="primary" type="submit" [loading]="busy()" [disabled]="!canSave()">{{ t(s.repo ? 'settings.save' : 'github.connect') }}</button>
              </div>
            </form>
            @if (s.repo) {
              <div class="hook stack">
                <h3>{{ t('github.webhookTitle') }}</h3>
                <p class="muted small">{{ t('github.webhookHelp') }}</p>
                <div class="kv"><span class="lbl">{{ t('github.payloadUrl') }}</span><code>{{ s.webhookUrl }}</code>
                  <button st-button size="sm" type="button" (click)="toasts.copy(s.webhookUrl, 'github.copied')">{{ t('github.copy') }}</button></div>
                @if (s.webhookSecret; as secret) {
                  <div class="kv"><span class="lbl">{{ t('github.secret') }}</span><code>{{ showSecret() ? secret : '••••••••••••' }}</code>
                    <span class="row tight">
                      <button st-button size="sm" variant="ghost" type="button" (click)="showSecret.set(!showSecret())">{{ t(showSecret() ? 'github.hide' : 'github.show') }}</button>
                      <button st-button size="sm" type="button" (click)="toasts.copy(secret, 'github.copied')">{{ t('github.copy') }}</button>
                    </span></div>
                } @else {
                  <div class="kv"><span class="lbl">{{ t('github.secret') }}</span><span class="muted small">{{ t('github.secretHidden') }}</span></div>
                }
                <p class="muted small">{{ s.lastWebhookAt ? t('github.lastWebhook', { date: i18n.date(s.lastWebhookAt) }) : t('github.noWebhook') }}</p>
              </div>
            }
          }
        </st-skeleton>
      }
    </section>
    <st-confirm-sheet [(open)]="unlinking" [title]="t('github.disconnect')" [message]="t('github.disconnectConfirm', { repo: s()?.repo ?? '' })"
      [danger]="true" [confirmLabel]="t('github.disconnect')" (confirmed)="disconnect()" />
  `,
  styles: `
    :host { display: block; margin-top: var(--sp-5); } /* sibling inside the skeleton, outside the page grid gap (like .danger) */
    .status { margin-bottom: var(--sp-4); } /* the skeleton slot is not a stack: no gap before the form */
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--sp-3); }
    .tight { gap: var(--sp-2); } .wrap { flex-wrap: wrap; }
    .grid2 { display: grid; gap: var(--sp-4); grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); align-items: start; }
    .bar { justify-content: flex-end; }
    .err { color: var(--danger-text); } .warn { color: var(--warning); font-weight: 560; }
    .hook { border-top: 1px solid var(--border); padding-top: var(--sp-4); }
    .kv { display: grid; grid-template-columns: minmax(0, 8rem) minmax(0, 1fr) auto; gap: var(--sp-3); align-items: center; }
    .kv code { overflow-wrap: anywhere; user-select: all; }
    .lbl { font-size: var(--fs-13); font-weight: 560; }
    @media (max-width: 600px) { .kv { grid-template-columns: minmax(0, 1fr); } }
  `,
})
export class SettingsGithub {
  private readonly ws = inject(Workspace);
  private readonly api = inject(SettingsApi);
  protected readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly ghError = githubError;
  protected readonly s = signal<GithubSettings | null>(null);
  protected readonly loadError = signal(false);
  protected readonly busy = signal(false);
  protected readonly unlinking = signal(false);
  protected readonly showSecret = signal(false);
  protected readonly formError = signal('');
  private seq = 0;

  protected readonly repo = signal('');
  protected readonly token = signal('');
  protected readonly sourceRoot = signal('');
  protected readonly tagPrefix = signal('');
  protected readonly autoIssues = signal(false);
  protected readonly threshold = signal('10');

  protected readonly repoError = computed(() => (!this.repo().trim() || parseRepo(this.repo()) ? '' : this.t('github.repoInvalid')));
  /** A first connection, or another repo than the saved one: the server does not point the saved token at a new repo. */
  protected readonly needsToken = computed(() => { const s = this.s(), r = parseRepo(this.repo()); return !s?.repo || (!!r && r.toLowerCase() !== s.repo.toLowerCase()); });
  protected readonly tokenError = computed(() => (/\s/.test(this.token().trim()) ? this.t('github.tokenInvalid')
    : this.s()?.repo && this.needsToken() && !this.token().trim() ? this.t('github.tokenAgain') : ''));
  protected readonly thresholdError = computed(() => (!this.autoIssues() || parseNumber(this.threshold(), 1, 1_000_000, true) !== null ? '' : this.t('github.thresholdInvalid')));
  protected readonly paused = computed(() => { const u = this.s()?.pausedUntil; return u && new Date(u).getTime() > Date.now() ? u : null; });

  /** The PUT body the form describes, or null while a field is invalid or nothing changed. */
  private readonly body = computed<GithubSettingsInput | null>(() => {
    const s = this.s(), repo = parseRepo(this.repo());
    if (!s || !repo || this.tokenError() || this.thresholdError() || (this.needsToken() && !this.token().trim())) return null;
    const threshold = this.autoIssues() ? parseNumber(this.threshold(), 1, 1_000_000, true)! : s.autoThreshold;
    const b: GithubSettingsInput = { repo, sourceRoot: this.sourceRoot().trim(), tagPrefix: this.tagPrefix().trim(), autoIssues: this.autoIssues(), autoThreshold: threshold };
    if (this.token().trim()) b.token = this.token().trim();
    const same = s.repo && repo.toLowerCase() === s.repo.toLowerCase() && !b.token && b.sourceRoot === s.sourceRoot && b.tagPrefix === s.tagPrefix
      && b.autoIssues === s.autoIssues && b.autoThreshold === s.autoThreshold;
    return same ? null : b;
  });
  protected readonly canSave = computed(() => !!this.body() && !this.busy());

  constructor() {
    // Keyed on the id: ws.refresh() after a save hands out a new project object, which must not wipe the form.
    const id = computed(() => this.ws.project()?.id);
    effect(() => { if (id()) untracked(() => void this.load()); });
  }

  protected async load(): Promise<void> {
    const p = this.ws.project();
    if (!p) return;
    const seq = ++this.seq; // a project switch while loading must not show the previous project's settings
    this.s.set(null); this.loadError.set(false); this.formError.set(''); this.showSecret.set(false);
    try { const s = await firstValueFrom(this.api.github(p.id)); if (seq === this.seq) this.fill(s); } catch { if (seq === this.seq) this.loadError.set(true); }
  }

  private fill(s: GithubSettings): void {
    this.s.set(s);
    this.repo.set(s.repo ?? ''); this.token.set(''); this.sourceRoot.set(s.sourceRoot); this.tagPrefix.set(s.tagPrefix);
    this.autoIssues.set(s.autoIssues); this.threshold.set(String(s.autoThreshold));
  }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.ws.project(), b = this.body(), first = !this.s()?.repo;
    if (!p || !b || this.busy()) return;
    this.busy.set(true); this.formError.set('');
    try {
      this.fill(await firstValueFrom(this.api.setGithub(p.id, b)));
      this.toasts.show(this.t(first ? 'github.connectedToast' : 'settings.saved'), 'success');
      await this.ws.refresh({ silent: true }).catch(() => undefined); // the chip and the error pages read the repo from the project
    } catch (err) { this.formError.set(reason(this.t, err)); } finally { this.busy.set(false); }
  }

  protected async disconnect(): Promise<void> {
    const p = this.ws.project();
    if (!p || this.busy()) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.deleteGithub(p.id));
      this.toasts.show(this.t('github.disconnected'), 'success');
      await this.ws.refresh({ silent: true }).catch(() => undefined);
      await this.load();
    } catch (err) { this.toasts.show(reason(this.t, err), 'error'); } finally { this.busy.set(false); }
  }
}
