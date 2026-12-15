import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal, untracked } from '@angular/core';
import { SessionComment } from '../../core/api-observe';
import { I18n } from '../../core/i18n';
import { Button } from '../../ui';
import { clock } from './story.text';

/** Timestamped comments of a replay: list (click = seek), add at the current time, delete (author or admin). */
@Component({
  selector: 'st-session-comments',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="box" [attr.aria-label]="t('comments.title')">
      <h2 class="small">{{ t('comments.title') }} @if (comments().length) { <span class="muted num">({{ comments().length }})</span> }</h2>
      @if (comments().length) {
        <ol class="list">
          @for (c of comments(); track c.id) {
            <li class="item">
              <button type="button" class="seek" (click)="seek.emit(c.offsetMs)" [title]="t('comments.seek')">
                <span class="t num">{{ clock(c.offsetMs) }}</span>
                <span class="body"><strong>{{ c.author?.name ?? t('comments.unknown') }}</strong> {{ c.text }}</span>
              </button>
              @if (canDelete(c)) {
                <button st-button size="sm" variant="ghost" type="button" (click)="remove.emit(c)" [attr.aria-label]="t('comments.delete')">&times;</button>
              }
            </li>
          }
        </ol>
      } @else {
        <p class="muted small">{{ t('comments.empty') }}</p>
      }
      @if (canWrite()) {
        <form class="add" (submit)="submit($event)">
          <label class="small" for="st-comment">{{ t('comments.addAt', { t: clock(time()) }) }}</label>
          <textarea id="st-comment" rows="2" maxlength="2000" [value]="draft()" (input)="draft.set($any($event.target).value)" (keydown.control.enter)="submit($event)" (keydown.meta.enter)="submit($event)"></textarea>
          <button st-button size="sm" variant="primary" type="submit" [loading]="busy()" [disabled]="!draft().trim()">{{ t('comments.add') }}</button>
        </form>
      }
    </section>
  `,
  styles: `
    .box { display: grid; gap: var(--sp-2); border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); padding: var(--sp-3); }
    h2 { margin: 0; font-weight: 600; }
    .list { list-style: none; margin: 0; padding: 0; max-height: 180px; overflow-y: auto; }
    .item { display: flex; align-items: start; gap: var(--sp-1); border-bottom: 1px solid var(--border); }
    .seek { flex: 1; display: grid; grid-template-columns: 3.5rem minmax(0, 1fr); gap: var(--sp-2); text-align: left; border: 0; background: none; padding: var(--sp-2) 0; cursor: pointer; font-size: var(--fs-13); }
    .seek:hover, .seek:focus-visible { background: var(--surface-2); }
    .t { color: var(--text-2); } .body { overflow-wrap: anywhere; }
    .add { display: grid; gap: var(--sp-2); }
    textarea { font: inherit; padding: var(--sp-2); border: 1px solid var(--border-strong); border-radius: var(--r-control); background: var(--surface); color: var(--text); resize: vertical; }
    .add button { justify-self: end; }
  `,
})
export class SessionComments {
  protected readonly t = inject(I18n).t;
  readonly comments = input.required<SessionComment[]>();
  /** Current player position, ms. */
  readonly time = input(0);
  readonly canWrite = input(false);
  readonly isAdmin = input(false);
  readonly userId = input<string | null>(null);
  readonly busy = input(false);
  readonly seek = output<number>();
  readonly add = output<{ offsetMs: number; text: string }>();
  readonly remove = output<SessionComment>();
  protected readonly draft = signal('');
  /** Last draft sent: its raw text and the comments listed at that time, to recognise its saved comment. */
  private submitted: { raw: string; text: string; known: Set<string> } | null = null;

  protected canDelete(c: SessionComment): boolean { return this.isAdmin() || (this.canWrite() && !!c.author && c.author.id === this.userId()); }
  protected readonly clock = clock; // same rounding as the player and the story

  protected submit(e: Event): void {
    e.preventDefault();
    const text = this.draft().trim();
    if (!text || this.busy()) return;
    this.submitted = { raw: this.draft(), text, known: new Set(this.comments().map((c) => c.id)) };
    this.add.emit({ offsetMs: this.time(), text });
  }

  constructor() {
    // The draft is cleared once its own comment shows up in the list, and only if it was not edited since: a failed save,
    // a deletion or another list change keeps the text.
    effect(() => {
      const list = this.comments();
      untracked(() => {
        const s = this.submitted;
        if (!s || !list.some((c) => !s.known.has(c.id) && c.text === s.text)) return;
        this.submitted = null;
        if (this.draft() === s.raw) this.draft.set('');
      });
    });
  }
}
