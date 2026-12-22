import { ChangeDetectionStrategy, Component, ElementRef, Injectable, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { LucideIconData, Search } from 'lucide-angular';
import { I18n } from '../core/i18n';
import { Icon } from './icon';

export interface Command { id: string; label: string; group?: string; icon?: LucideIconData; run: () => void }

/** Commands are provided by whoever owns them (shell: views and projects). Ctrl/Cmd+K opens the palette (FR-UI-06). */
@Injectable({ providedIn: 'root' })
export class Commands {
  readonly open = signal(false);
  readonly list = signal<Command[]>([]);
}

/** Case and accents do not count: "apercu" finds "Aperçu". */
const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Subsequence match, higher is better; -1 = no match. */
export function score(label: string, q: string): number {
  const s = fold(label); q = fold(q).trim();
  if (!q) return 0;
  const at = s.indexOf(q);
  if (at >= 0) return 100 - at;
  let i = 0;
  for (const ch of s) if (ch === q[i]) i++;
  return i === q.length ? 10 : -1;
}

@Component({
  selector: 'st-command-palette',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'global($event)' },
  template: `
    <dialog #dlg [attr.aria-label]="t('palette.open')" (cancel)="$event.preventDefault(); close()" (pointerdown)="down($event.target === dlg)" (click)="backdrop($event.target === dlg)">
      <div class="panel">
        <div class="search">
          <st-icon [icon]="searchIcon" />
          <input #q role="combobox" aria-expanded="true" aria-controls="cmd-list" [attr.aria-activedescendant]="results().length ? 'cmd-' + cursor() : null" aria-autocomplete="list"
            [attr.placeholder]="t('palette.placeholder')" [attr.aria-label]="t('palette.placeholder')" [value]="query()"
            (input)="query.set($any($event.target).value); cursor.set(0)" (keydown)="key($event)" />
        </div>
        <ul id="cmd-list" role="listbox">
          @for (c of results(); track c.id; let i = $index) {
            <li role="option" [id]="'cmd-' + i" [attr.aria-selected]="i === cursor()" (pointermove)="cursor.set(i)" (click)="run(c)">
              @if (c.icon) { <st-icon [icon]="c.icon" [size]="16" /> }
              <span>{{ c.label }}</span><span class="grp small muted">{{ c.group }}</span>
            </li>
          } @empty { <li class="none muted">{{ t('palette.none') }}</li> }
        </ul>
      </div>
    </dialog>
  `,
  styles: `
    dialog { border: 0; padding: 0; background: none; color: var(--text); margin: 12vh auto auto; width: min(560px, calc(100vw - 2 * var(--sp-4))); overflow: visible; }
    dialog::backdrop { background: var(--scrim); animation: st-fade-in var(--dur-fast) linear; }
    /* Glass sheet (dense --sheet-bg: text sits on it), thin bright top edge, hairline that turns strong under prefers-contrast: more. */
    .panel { background: var(--sheet-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur); border-radius: var(--r-sheet);
      box-shadow: inset 0 0 0 1px var(--border), inset 0 1px 0 var(--glass-edge), var(--elev-2); overflow: hidden; animation: st-rise-in var(--dur-standard) var(--ease); }
    .search { display: flex; align-items: center; gap: var(--sp-3); padding: 0 var(--sp-5); border-bottom: 1px solid var(--border); color: var(--glass-text-2); }
    input { flex: 1; min-width: 0; min-height: 56px; background: none; border: 0; outline: 0; color: var(--text); font-size: var(--fs-17); letter-spacing: var(--track-17); }
    input::placeholder { color: var(--glass-text-2); opacity: 1; }
    .search:focus-within { box-shadow: inset 0 -2px 0 var(--focus); }
    ul { list-style: none; margin: 0; padding: var(--sp-2); max-height: 50vh; overflow: auto; }
    li { display: flex; align-items: center; gap: var(--sp-3); min-height: 40px; padding: 0 var(--sp-3); border-radius: 14px; cursor: pointer; font-size: var(--fs-14); font-weight: 500; }
    li st-icon { flex: none; color: var(--glass-text-2); }
    li[aria-selected='true'] { background: var(--primary-tint); color: var(--text); }
    li[aria-selected='true'] st-icon { color: var(--primary-text); }
    li > span:not(.grp) { flex: 1 1 auto; min-width: 0; }
    /* The group label gives way to the result: at most 45% of the row, cut with an ellipsis. */
    .grp { margin-left: auto; flex: 0 1 auto; min-width: 0; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--glass-text-2); font-weight: 500; }
    .none { cursor: default; color: var(--glass-text-2); }
    input { text-overflow: ellipsis; }
    @media (pointer: coarse) { li { min-height: 44px; } }
    /* phones: the group moves under the result, which keeps the full row */
    @media (max-width: 480px) {
      li { flex-wrap: wrap; row-gap: 0; padding-block: 6px; }
      .grp { flex-basis: 100%; max-width: none; margin-left: 0; }
      li:has(> st-icon) .grp { padding-left: calc(16px + var(--sp-3)); }
    }
  `,
})
export class CommandPalette {
  protected readonly cmds = inject(Commands);
  protected readonly t = inject(I18n).t;
  protected readonly searchIcon = Search;
  private downOnBackdrop = false; // a text selection dragged out of the input must not close the palette
  // Methods returning void, not expressions in the template: Angular calls preventDefault() when a listener returns false, which blocks focus and text selection.
  protected down(onBackdrop: boolean): void { this.downOnBackdrop = onBackdrop; }
  protected backdrop(onBackdrop: boolean): void { if (onBackdrop && this.downOnBackdrop) this.close(); }
  protected readonly query = signal('');
  protected readonly cursor = signal(0);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('q');
  protected readonly results = computed(() => {
    const q = this.query();
    return this.cmds.list().map((c) => ({ c, s: score(`${c.label} ${c.group ?? ''}`, q) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.c).slice(0, 50);
  });

  constructor() {
    effect(() => {
      const open = this.cmds.open();
      untracked(() => {
        const d = this.dlg().nativeElement;
        if (open && !d.open) { this.query.set(''); this.cursor.set(0); d.showModal(); this.input().nativeElement.focus(); }
        else if (!open && d.open) d.close();
      });
    });
  }

  protected global(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); this.cmds.open.update((v) => !v); }
  }
  protected close(): void { this.cmds.open.set(false); }
  protected run(c: Command): void { this.close(); c.run(); }
  protected key(e: KeyboardEvent): void {
    const n = this.results().length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      this.cursor.update((i) => (n ? (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n : 0));
      document.getElementById(`cmd-${this.cursor()}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { const c = this.results()[this.cursor()]; if (c) this.run(c); }
  }
}
