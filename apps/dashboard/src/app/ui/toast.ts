import { ChangeDetectionStrategy, Component, Injectable, inject, signal } from '@angular/core';
import { I18n } from '../core/i18n';

export interface ToastItem { id: number; message: string; tone: 'info' | 'success' | 'error'; leaving: boolean }
const LIFETIME = 4000, EXIT = 150;

/** `inject(Toasts).show('Saved')`. Disappears after 4s; hover or keyboard focus pauses the countdown. */
@Injectable({ providedIn: 'root' })
export class Toasts {
  readonly items = signal<ToastItem[]>([]);
  private seq = 0;
  private readonly t = inject(I18n).t;
  private timers = new Map<number, { t?: ReturnType<typeof setTimeout>; left: number; at: number }>();

  /** The same message again replaces the one on screen (announced again, for another 4s) instead of piling up. */
  show(message: string, tone: ToastItem['tone'] = 'info'): number {
    const id = ++this.seq, same = (i: ToastItem) => i.message === message && i.tone === tone;
    for (const i of this.items().filter(same)) { clearTimeout(this.timers.get(i.id)?.t); this.timers.delete(i.id); }
    this.items.update((l) => [...l.filter((i) => !same(i)), { id, message, tone, leaving: false }]);
    this.timers.set(id, { left: LIFETIME, at: 0 });
    this.resume(id);
    return id;
  }
  /** Copies `text` to the clipboard and confirms with a toast; `okKey` is the i18n key of the success message. */
  async copy(text: string, okKey: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); this.show(this.t(okKey), 'success'); } catch { this.show(this.t('copy.failed'), 'error'); }
  }
  pause(id: number): void {
    const s = this.timers.get(id);
    if (!s?.t) return;
    clearTimeout(s.t); s.t = undefined; s.left -= Date.now() - s.at;
  }
  resume(id: number): void {
    const s = this.timers.get(id);
    if (!s || s.t) return;
    s.at = Date.now();
    s.t = setTimeout(() => this.dismiss(id), s.left);
  }
  dismiss(id: number): void {
    const s = this.timers.get(id);
    if (s) clearTimeout(s.t);
    this.timers.delete(id);
    this.items.update((l) => l.map((i) => (i.id === id ? { ...i, leaving: true } : i)));
    setTimeout(() => this.items.update((l) => l.filter((i) => i.id !== id)), EXIT);
  }
}

@Component({
  selector: 'st-toast-region',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="region" aria-live="polite">
      @for (x of toasts.items(); track x.id) {
        <div class="toast" [class.leaving]="x.leaving" [class.error]="x.tone === 'error'" [attr.role]="x.tone === 'error' ? 'alert' : 'status'"
          (pointerenter)="toasts.pause(x.id)" (pointerleave)="toasts.resume(x.id)" (focusin)="toasts.pause(x.id)" (focusout)="toasts.resume(x.id)">
          <span>{{ x.message }}</span>
          <button type="button" [attr.aria-label]="t('common.close')" (click)="toasts.dismiss(x.id)">×</button>
        </div>
      }
    </div>
  `,
  styles: `
    .region { position: fixed; z-index: 1000; right: var(--sp-4); bottom: calc(var(--sp-4) + var(--bottom-bar) + var(--offline-bar)); display: grid; gap: var(--sp-2); justify-items: end; pointer-events: none; }
    /* Glass card (--sheet-bg: dense enough for text; opaque under reduced transparency, more contrast or no backdrop-filter) with a bright top edge */
    .toast { pointer-events: auto; display: flex; align-items: center; gap: var(--sp-2); max-width: min(420px, calc(100vw - 2 * var(--sp-4))); padding: var(--sp-1) var(--sp-1) var(--sp-1) var(--sp-4);
      min-height: 48px; font-weight: 500; background: var(--sheet-bg); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border); border-top-color: var(--glass-edge); border-radius: var(--r-card); box-shadow: var(--elev-2); animation: toast-in var(--dur-standard) var(--ease); }
    .toast > span { padding-block: var(--sp-2); }
    .toast.error { border-color: var(--danger); }
    .toast.leaving { animation: toast-out 150ms var(--ease) forwards; }
    button { flex: none; background: none; border: 0; cursor: pointer; color: var(--text-2); font-size: var(--fs-17); line-height: 1; min-width: var(--hit); min-height: var(--hit); border-radius: var(--r-pill);
      transition: background-color var(--dur-instant) var(--ease), color var(--dur-instant) var(--ease); }
    button:hover { background: var(--hover); color: var(--text); }
    @keyframes toast-in { from { opacity: 0; transform: translateY(var(--shift-md)); } }
    @keyframes toast-out { to { opacity: 0; } }
  `,
})
export class ToastRegion { protected readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
}
