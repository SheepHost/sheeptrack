import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { AiSummaryState, ObserveApi } from '../../core/api-observe';
import { I18n } from '../../core/i18n';
import { Badge, Button, Skeleton } from '../../ui';
import { fmtDuration } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { generateErrorKey, outcomeTone, summaryUiState, toPlayerSegments } from './ai-summary.logic';
import { Segment } from './player-protocol';

/**
 * "AI summary" block of the session page: built by the server from the session events (no video), generated on demand.
 * Clicking a friction or a phase seeks the player; the phases are also drawn on the player track (segments).
 */
@Component({
  selector: 'st-session-ai-summary',
  imports: [Badge, Button, LoadError, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack ai" aria-labelledby="ai-title" [attr.aria-busy]="generating() || ui() === 'loading'">
      <header class="row head">
        <h2 id="ai-title">{{ t('sessions.ai.title') }}</h2>
        @if (summary(); as s) { <st-badge [tone]="tone(s.outcome)">{{ t('sessions.ai.outcome.' + s.outcome) }}</st-badge> }
        @if (canGenerate() && (ui() === 'none' || ui() === 'ready')) {
          <button st-button size="sm" [variant]="ui() === 'none' ? 'primary' : 'secondary'" type="button" class="gen" [loading]="generating()" (click)="generate()">
            {{ t(ui() === 'none' ? 'sessions.ai.generate' : 'sessions.ai.regenerate') }}
          </button>
        }
      </header>

      @switch (ui()) {
        @case ('loading') { <st-skeleton [loading]="true" [lines]="3" /> }
        @case ('error') { <st-load-error (retry)="load()" /> }
        @case ('not_configured') { <p class="muted small">{{ t('sessions.ai.notConfigured') }}</p> }
        @case ('none') {
          <p class="muted small">{{ t(canGenerate() ? 'sessions.ai.none' : 'sessions.ai.noneReadOnly') }}</p>
          @if (generating()) { <st-skeleton [loading]="true" [lines]="3" /> }
        }
        @case ('ready') {
          @if (summary(); as s) {
            <p class="summary">{{ s.summary }}</p>
            <p class="small"><strong>{{ t('sessions.ai.intent') }}</strong> {{ s.intent }}</p>

            @if (s.segments.length) {
              <div class="stack tight">
                <h3 class="small">{{ t('sessions.ai.phases') }}</h3>
                <ol class="steps">
                  @for (g of s.segments; track $index) {
                    <li><button type="button" class="step" (click)="seek.emit(g.startMs)" [attr.aria-label]="t('sessions.ai.seekTo', { t: clock(g.startMs) }) + ' — ' + g.label">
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
                    <li><button type="button" class="step" (click)="seek.emit(f.t)" [attr.aria-label]="t('sessions.ai.seekTo', { t: clock(f.t) }) + ' — ' + f.text">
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
            <p class="muted small">{{ t('sessions.ai.generated', { date: i18n.date(s.createdAt) }) }} · {{ t('sessions.ai.privacy') }}</p>
          }
        }
      }
      @if (genError(); as k) { <p class="small err" role="alert">{{ t(k) }}</p> }
    </section>
  `,
  styles: `
    .ai { gap: var(--sp-3); }
    .head { align-items: center; gap: var(--sp-2); flex-wrap: wrap; } .head h2 { margin: 0; } .gen { margin-left: auto; }
    .summary { margin: 0; } .tight { gap: var(--sp-1); } h3 { margin: 0; color: var(--text-2); }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    .step { display: grid; grid-template-columns: auto 3.5rem minmax(0, 1fr); gap: var(--sp-2); align-items: center; width: 100%; text-align: left; border: 0; background: none;
      padding: var(--sp-1) var(--sp-2); min-height: var(--hit); border-radius: var(--r-control); cursor: pointer; color: inherit; font: inherit; font-size: var(--fs-13); }
    .step:hover, .step:focus-visible { background: var(--surface-2); }
    .t { color: var(--text-2); }
    .dot { width: 10px; height: 10px; border-radius: 3px; background: var(--border); }
    .dot[data-tone='good'] { background: var(--primary); } .dot[data-tone='bad'] { background: var(--danger); }
    .steps li:not(:has(.dot)) .step { grid-template-columns: 3.5rem minmax(0, 1fr); }
    .repro { margin: 0; padding-left: 1.25rem; display: grid; gap: var(--sp-1); }
    .err { margin: 0; color: var(--danger-text); }
  `,
})
export class SessionAiSummary {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(ObserveApi);

  readonly project = input<string | null>(null);
  readonly sessionId = input.required<string>();
  /** Members and above may spend the project's AI budget. */
  readonly canGenerate = input(false);
  /** Player time (ms) to jump to. */
  readonly seek = output<number>();
  /** Phases to draw on the player track. */
  readonly segments = output<Segment[]>();

  private readonly state = signal<AiSummaryState | undefined>(undefined);
  private readonly failed = signal(false);
  protected readonly generating = signal(false);
  protected readonly genError = signal<string | null>(null);
  protected readonly ui = computed(() => summaryUiState(this.state(), this.failed()));
  protected readonly summary = computed(() => { const s = this.state(); return s?.status === 'ready' ? s.summary : null; });
  protected readonly tone = outcomeTone;
  protected readonly clock = fmtDuration;
  private gen = 0;

  constructor() {
    effect(() => { this.project(); this.sessionId(); untracked(() => void this.load()); });
    effect(() => { const s = this.state(); untracked(() => this.segments.emit(toPlayerSegments(s))); });
  }

  async load(): Promise<void> {
    const p = this.project(), id = this.sessionId(), gen = ++this.gen;
    // Another session: a generation still running belongs to the previous one (its request is ignored on return).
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
      const s = await this.api.generateAiSummary(p, id, this.i18n.lang() === 'fr' ? 'fr' : 'en');
      if (gen === this.gen) this.state.set(s);
    } catch (e) {
      if (gen === this.gen) this.genError.set(generateErrorKey(e instanceof HttpErrorResponse ? e.status : undefined));
    } finally { if (gen === this.gen) this.generating.set(false); } // a stale request must not clear a newer one's state
  }
}
