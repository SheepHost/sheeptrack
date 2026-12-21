import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, input, model, untracked, viewChild } from '@angular/core';
import { X } from 'lucide-angular';
import { I18n } from '../core/i18n';
import { Button } from './button';
import { Icon } from './icon';

let uid = 0;

/**
 * Modal sheet on a native <dialog> (focus trap, Esc, inert page). Slides up (250ms; a plain fade under reduced motion, see motion.css), scrim fades in 150ms; on narrow screens
 * it docks to the bottom. Frosted material with an opaque fallback (--sheet-bg).
 */
@Component({
  selector: 'st-sheet',
  imports: [Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #dlg [attr.aria-labelledby]="id" (cancel)="$event.preventDefault(); close()" (pointerdown)="down($event)" (click)="backdrop($event)">
      <div class="panel">
        <header>
          <h2 [id]="id">{{ title() }}</h2>
          <button st-button variant="ghost" size="icon" type="button" [attr.aria-label]="t('common.close')" (click)="close()"><st-icon [icon]="x" [size]="16" /></button>
        </header>
        <div class="body"><ng-content /></div>
        <footer><ng-content select="[sheet-actions]" /></footer>
      </div>
    </dialog>
  `,
  styles: `
    dialog { border: 0; padding: 0; background: none; color: var(--text); max-width: none; max-height: none; width: 100vw; height: 100dvh; overflow: visible; }
    dialog:not([open]) { display: none; }
    dialog::backdrop { background: var(--scrim); animation: st-fade-in var(--dur-fast) linear; }
    dialog[open] { display: grid; place-items: center; }
    /* Liquid Glass, dense enough for text (--sheet-bg); the tokens turn it opaque under reduced transparency, more contrast or no backdrop-filter */
    .panel { width: min(520px, calc(100vw - 2 * var(--sp-4))); max-height: 86dvh; overflow: auto; background: var(--sheet-bg); backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur); border: 1px solid var(--border); border-top-color: var(--glass-edge); border-radius: var(--r-sheet); box-shadow: var(--elev-2); padding: var(--sp-5);
      display: grid; gap: var(--sp-4); animation: sheet-in var(--dur-standard) var(--ease); }
    dialog.closing .panel { animation: sheet-out var(--dur-fast) var(--ease) forwards; }
    dialog.closing::backdrop { animation: st-fade-out var(--dur-fast) linear forwards; }
    header { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); }
    h2 { font-size: var(--fs-22); line-height: var(--lh-22); letter-spacing: var(--track-22); font-weight: 650; }
    /* close: a quiet round button, filled with --hover so it reads as a control on the glass */
    header .btn { flex: none; margin-right: calc(var(--sp-2) * -1); background: var(--hover); color: var(--text-2); }
    header .btn:hover { color: var(--text); }
    /* The actions stay in view at the bottom of a sheet that scrolls (short screens, landscape phones): the footer sticks to the panel's
       bottom edge, on the sheet's own material (blurred, so the fields scrolling under it do not show through). The sticky edge is the
       panel's padding edge, so a negative bottom equal to that padding puts the footer flush with the border. */
    footer { display: flex; justify-content: flex-end; gap: var(--sp-2); flex-wrap: wrap; position: sticky; bottom: calc(-1 * var(--sp-5)); z-index: 1;
      margin: calc(-1 * var(--sp-2)) calc(-1 * var(--sp-5)) calc(-1 * var(--sp-5)); padding: var(--sp-2) var(--sp-5) var(--sp-5);
      background: var(--sheet-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur); border-radius: 0 0 var(--r-sheet) var(--r-sheet); }
    /* That material over the panel's own is a second, lighter band in the light theme: it is there only while there is something to scroll
       under the footer (a sheet that does not scroll, or is scrolled to its end, has none). Browsers without scroll timelines keep it always. */
    @supports (animation-timeline: scroll()) {
      footer { background: none; backdrop-filter: none; -webkit-backdrop-filter: none; animation: sheet-footer linear both; animation-timeline: scroll(nearest); }
    }
    @keyframes sheet-footer { 0%, 95% { background: var(--sheet-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur); } 100% { background: transparent; backdrop-filter: none; -webkit-backdrop-filter: none; } }
    /* after the rule above (same specificity): an empty footer must not sit, invisible, over the last field and catch its clicks */
    footer:not(:has(*)) { display: none; }
    @keyframes sheet-in { from { opacity: 0; transform: translateY(var(--shift-sheet)); } }
    @keyframes sheet-out { to { opacity: 0; transform: translateY(var(--shift-md)); } }
    @keyframes st-fade-out { to { opacity: 0; } }
    /* landscape phones: the sheet may use almost the whole height */
    @media (max-height: 480px) { .panel { max-height: 96dvh; } }
    @media (max-width: 720px) {
      dialog[open] { place-items: end center; }
      .panel { width: 100vw; border-radius: var(--r-sheet) var(--r-sheet) 0 0; }
      footer { border-radius: 0; }
      @keyframes sheet-in { from { opacity: var(--dock-opacity); transform: translateY(var(--shift-dock)); } }
    }
  `,
})
export class Sheet {
  readonly open = model(false);
  readonly title = input.required<string>();
  protected readonly t = inject(I18n).t;
  protected readonly x = X;
  protected readonly id = `st-sheet-${uid++}`;
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');

  constructor() {
    effect(() => {
      const open = this.open();
      untracked(() => {
        const d = this.dlg().nativeElement;
        if (open && !d.open) {
          d.classList.remove('closing'); d.showModal();
          // A panel that scrolls is itself focusable, so showModal() may land on it (an unnamed region for a screen reader):
          // start on the close button instead, unless the content asked for a field ([autofocus]) and got it.
          const at = document.activeElement;
          if (!at || at === d || at === d.querySelector('.panel')) d.querySelector<HTMLElement>('header button')?.focus();
        }
        else if (open) d.classList.remove('closing'); // reopened while it was sliding out: it stays open
        else if (d.open) this.finish(d);
      });
    });
  }

  protected close(): void { this.open.set(false); }
  /** A drag that starts in a field and ends outside the panel also clicks the <dialog>: close only if it began there. */
  private downOnBackdrop = false;
  /** A method, not `downOnBackdrop = …` in the template: Angular calls preventDefault() when a listener returns false, which cancelled the
   *  mouse events of every pointer press inside the sheet and so kept the fields from taking focus. */
  protected down(e: PointerEvent): void { this.downOnBackdrop = e.target === e.currentTarget; }
  protected backdrop(e: MouseEvent): void { if (e.target === this.dlg().nativeElement && this.downOnBackdrop) this.close(); }

  private finish(d: HTMLDialogElement): void {
    d.classList.add('closing');
    // The exit animation ends later: if the sheet was reopened meanwhile (the model says open), it must not be closed under the user.
    const done = () => { if (this.open()) return; d.classList.remove('closing'); if (d.open) d.close(); };
    const p = d.querySelector('.panel')?.getAnimations?.()[0];
    p ? void p.finished.then(done, done) : done();
  }
}
