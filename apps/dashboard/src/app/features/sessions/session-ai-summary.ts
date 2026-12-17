import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { AiSummaryState, AiUsage, ObserveApi } from '../../core/api-observe';
import { I18n } from '../../core/i18n';
import { Badge, Button, Skeleton } from '../../ui';
import { fmtDuration } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { capReached, generateError, otherLanguage, outcomeTone, summaryUiState } from './ai-summary.logic';

/**
 * "AI summary" tab of the session page. The server builds it from the session events (no video, no personal data) on the instance's
 * Anthropic key, on demand, counted against the organization's monthly allowance. Phases and frictions seek the player.
 */
@Component({
  selector: 'st-session-ai-summary',
  imports: [Badge, Button, LoadError, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="ai stack" [attr.aria-label]="t('sessions.ai.title')" [attr.aria-busy]="generating() || ui() === 'loading'">
      @switch (ui()) {
        @case ('loading') { <st-skeleton [loading]="true" [lines]="3" /> }
        @case ('error') { <st-load-error (retry)="load()" /> }
        @case ('not_configured') {
          <div class="stack tight" data-test="ai-not-configured">
            <p class="strong">{{ t('sessions.ai.notConfigured') }}</p>
            <p class="muted small">{{ t('sessions.ai.notConfiguredHint') }}</p>
          </div>
        }
        @case ('none') {
          <p class="muted small">{{ t(canGenerate() ? 'sessions.ai.none' : 'sessions.ai.noneReadOnly') }}</p>
          @if (canGenerate()) {
            <div><button st-button variant="primary" size="sm" type="button" [loading]="generating()" [disabled]="limited()" (click)="generate()">{{ t('sessions.ai.generate') }}</button></div>
          }
          @if (generating()) { <st-skeleton [loading]="true" [lines]="3" /> }
        }
        @case ('ready') {
          @if (summary(); as s) {
            <div class="row head">
              <st-badge [tone]="tone(s.outcome)">{{ t('sessions.ai.outcome.' + s.outcome) }}</st-badge>
              @if (canGenerate()) {
                <button st-button size="sm" type="button" class="regen" [loading]="generating()" [disabled]="limited()" (click)="generate()">{{ t('sessions.ai.regenerate') }}</button>
              }
            </div>
            @if (foreign()) {
              <p class="small notice" data-test="ai-other-lang">
                {{ t('sessions.ai.otherLang', { lang: t('sessions.ai.lang.' + s.lang) }) }}
                @if (canGenerate() && !limited()) { <button type="button" class="link" [disabled]="generating()" (click)="generate()">{{ t('sessions.ai.regenerateIn', { lang: t('sessions.ai.lang.' + i18n.lang()) }) }}</button> }
              </p>
            }
            <p class="summary">{{ s.summary }}</p>
            <p class="small"><strong>{{ t('sessions.ai.intent') }}</strong> {{ s.intent }}</p>

            @if (s.segments.length) {
              <div class="stack tight">
                <h3 class="small">{{ t('sessions.ai.phases') }}</h3>
                <ol class="steps">
                  @for (g of s.segments; track $index) {
                    <li><button type="button" class="step" (click)="seek.emit(g.startMs)" [attr.aria-label]="t('sessions.ai.seekTo', { t: clock(g.startMs) }) + ', ' + g.label">
                      <span class="dot" [attr.data-tone]="g.tone" aria-hidden="true"></span>
                      <span class="t num">{{ clock(g.startMs) }}</span><span>{{ g.label }}</span>
                    </button></li>
                  }
                </ol>
              </div>
            }

            @if (s.frictions.length) {
              <div class="stack tight">
                <h3 class="small">{{ t('sessions.ai.frictions') }}</h3>
                <ol class="steps">
                  @for (f of s.frictions; track $index) {
                    <li><button type="button" class="step nodot" (click)="seek.emit(f.t)" [attr.aria-label]="t('sessions.ai.seekTo', { t: clock(f.t) }) + ', ' + f.text">
                      <span class="t num">{{ clock(f.t) }}</span><span>{{ f.text }}</span>
                    </button></li>
                  }
                </ol>
              </div>
            }

            @if (s.reproSteps.length) {
              <div class="stack tight">
                <h3 class="small">{{ t('sessions.ai.repro') }}</h3>
                <ol class="repro small">@for (r of s.reproSteps; track $index) { <li>{{ r }}</li> }</ol>
              </div>
            }
            <p class="muted small">{{ t('sessions.ai.generated', { date: i18n.date(s.createdAt) }) }}</p>
            <p class="muted small">{{ t('sessions.ai.privacy') }}</p>
          }
        }
      }
      @if (genError(); as k) { <p class="small err" role="alert">{{ t(k, errorParams()) }}</p> }
      @if (usage(); as u) {
        @if (ui() === 'none' || ui() === 'ready') {
          <p class="small muted usage" data-test="ai-usage">
            @if (u.cap === 0) { {{ t('sessions.ai.disabled') }} }
            @else if (limited() && !genError()) { {{ t('sessions.ai.limitReached', { used: u.used, cap: u.cap, date: i18n.date(u.resetsAt) }) }} }
            @else { {{ t('sessions.ai.usage', { used: u.used, cap: u.cap }) }} }
          </p>
        }
      }
    </section>
  `,
  styles: `
    .ai { gap: var(--sp-3); padding: var(--sp-1) 0; }
    .head { align-items: center; gap: var(--sp-2); flex-wrap: wrap; } .regen { margin-left: auto; }
    .summary { margin: 0; } .tight { gap: var(--sp-1); } h3 { margin: 0; color: var(--text-2); } p { margin: 0; }
    .strong { font-weight: 600; }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    .step { display: grid; grid-template-columns: auto 3.5rem minmax(0, 1fr); gap: var(--sp-2); align-items: center; width: 100%; text-align: left; border: 0; background: none;
      padding: var(--sp-1) var(--sp-2); min-height: var(--hit); border-radius: var(--r-control); cursor: pointer; color: inherit; font: inherit; font-size: var(--fs-13); }
    .step.nodot { grid-template-columns: 3.5rem minmax(0, 1fr); }
    .step:hover, .step:focus-visible { background: var(--hover); }
    .t { color: var(--text-2); }
    .dot { width: 10px; height: 10px; border-radius: 3px; background: var(--border-strong); }
    .dot[data-tone='good'] { background: var(--primary); } .dot[data-tone='bad'] { background: var(--danger); }
    .repro { margin: 0; padding-left: 1.25rem; display: grid; gap: var(--sp-1); }
    .notice { color: var(--text-2); }
    .link { border: 0; background: none; padding: 0; color: var(--primary-text); font: inherit; font-weight: 600; cursor: pointer; }
    .link:disabled { opacity: 0.5; cursor: default; }
    .err { color: var(--danger-text); }
  `,
})
export class SessionAiSummary {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(ObserveApi);

  readonly project = input<string | null>(null);
  readonly sessionId = input.required<string>();
  /** Members and above may spend the organization's monthly summaries. */
  readonly canGenerate = input(false);
  /** Player time (ms) to jump to. */
  readonly seek = output<number>();

  private readonly state = signal<AiSummaryState | undefined>(undefined);
  private readonly failed = signal(false);
  protected readonly generating = signal(false);
  protected readonly genError = signal<string | null>(null);
  protected readonly errorParams = signal<Record<string, string | number>>({});
  protected readonly ui = computed(() => summaryUiState(this.state(), this.failed()));
  protected readonly summary = computed(() => { const s = this.state(); return s?.status === 'ready' ? s.summary : null; });
  protected readonly usage = computed<AiUsage | null>(() => this.state()?.usage ?? null);
  protected readonly limited = computed(() => capReached(this.usage()));
  protected readonly foreign = computed(() => otherLanguage(this.summary(), this.viewerLang()));
  protected readonly tone = outcomeTone;
  protected readonly clock = fmtDuration;
  private gen = 0;

  constructor() {
    effect(() => { this.project(); this.sessionId(); untracked(() => void this.load()); });
  }

  private viewerLang(): 'fr' | 'en' { return this.i18n.lang() === 'fr' ? 'fr' : 'en'; }

  async load(): Promise<void> {
    const p = this.project(), id = this.sessionId(), gen = ++this.gen;
    // Another session: a generation still running belongs to the previous one (its answer is ignored on return).
    this.state.set(undefined); this.failed.set(false); this.genError.set(null); this.generating.set(false);
    if (!p) return;
    try {
      const s = await this.api.aiSummary(p, id);
      if (gen === this.gen) this.state.set(s);
    } catch { if (gen === this.gen) this.failed.set(true); }
  }

  protected async generate(): Promise<void> {
    const p = this.project(), id = this.sessionId(), gen = this.gen;
    if (!p || this.generating()) return;
    this.generating.set(true); this.genError.set(null);
    try {
      const s = await this.api.generateAiSummary(p, id, this.viewerLang());
      if (gen === this.gen) this.state.set(s);
    } catch (e) {
      if (gen !== this.gen) return;
      const err = generateError(e instanceof HttpErrorResponse ? e.status : undefined, e instanceof HttpErrorResponse ? e.error : null);
      const u = err.usage;
      if (u) this.state.update((s) => (s ? { ...s, usage: u } : s)); // the button then stays disabled until the reset date
      this.errorParams.set(u ? { used: u.used, cap: u.cap, date: this.i18n.date(u.resetsAt) } : {});
      this.genError.set(err.key);
    } finally { if (gen === this.gen) this.generating.set(false); } // a stale request must not clear a newer one's state
  }
}
