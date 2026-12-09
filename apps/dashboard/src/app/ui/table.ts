import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, TemplateRef, contentChild, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Download } from 'lucide-angular';
import { I18n } from '../core/i18n';
import type { GuideSlug } from '../features/help/guide.model';
import { Button } from './button';
import { EmptyState } from './empty-state';
import { Icon } from './icon';
import { Skeleton } from './skeleton';
import { Toasts } from './toast';

/** `hideLabel`: header text stays for screen readers only (the card title already names the column, e.g. Pays / Pays). */
/** `actions`: row shortcuts, shown on hover and keyboard focus (always visible on touch screens, which cannot hover). */
export interface Column<T = any> { key: string; label: string; num?: boolean; hideLabel?: boolean; actions?: boolean; value?: (row: T) => string | number }
export const CASCADE_ROWS = 8, CASCADE_STEP_MS = 20;
let tableUid = 0;

/** A cell starting with = + - @ (or a tab/CR) is run as a formula by spreadsheets: event names and properties come from visitors of the tracked site. */
const FORMULA_START = /^[=+\-@\t\r]/;
/**
 * A number the page already formatted as text ("-5", "12 345,6", "42%", the "-" placeholder) in a `num` column: prefixing it with an
 * apostrophe would show a literal ' in Excel, and digits, separators and % cannot form a formula, so it is left as is.
 */
const FORMATTED_NUMBER = /^(?:[+-]?[\d .,\u00a0\u202f]+%?|-)$/;
/**
 * `sep`: ';' for the French Excel, which expects it; ',' elsewhere. With ';' the decimal point of raw numbers becomes a comma (the same
 * locale reads "1.5" as text or a date). Numbers the page pre-formatted as strings are exported exactly as displayed, so they follow the UI language already.
 */
export function toCsv(cols: Column[], rows: any[], sep = ','): string {
  const esc = (v: unknown, numeric = false) => {
    const s = typeof v === 'number' && sep === ';' ? String(v).replace('.', ',') : String(v ?? '');
    const formula = FORMULA_START.test(s) && typeof v !== 'number' && !(numeric && typeof v === 'string' && FORMATTED_NUMBER.test(s));
    return `"${(formula ? `'${s}` : s).replaceAll('"', '""')}"`;
  };
  const cell = (c: Column, r: any) => (c.value ? c.value(r) : r[c.key]);
  return [cols.map((c) => esc(c.label)).join(sep), ...rows.map((r) => cols.map((c) => esc(cell(c, r), !!c.num)).join(sep))].join('\n');
}

/**
 * Airy data table, frameless: no border, fill or shadow of its own (the surrounding .card or the page provides the surface);
 * rows are split by hairlines, the header is quiet. Inside a .card the outer cells align with the card title.
 * First 8 rows cascade in (20ms apart) the first time data arrives, then nothing animates (scroll stays calm).
 * A clickable row stays a `row` (no role override, which would drop the table semantics and nest controls inside a "button"):
 * it is focusable and opens on click, Enter or Space; controls inside it keep their own keys. Without a role the row no longer says it can be
 * activated, so it points (aria-describedby) at a screen-reader-only hint.
 * Custom cells: `<ng-template stCell let-row let-col="col">`. `csvName` adds an "Export CSV" button (FR-UI-07).
 */
@Component({
  selector: 'st-table',
  imports: [NgTemplateOutlet, Skeleton, EmptyState, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (csvName() && rows().length) {
      <div class="tools"><button st-button size="sm" variant="ghost" type="button" (click)="exportCsv()"><st-icon [icon]="dl" [size]="16" /> {{ t('table.export') }}</button></div>
    }
    <st-skeleton [loading]="loading()" [lines]="6">
      @if (rows().length) {
        <div class="scroll" tabindex="0" [attr.aria-label]="caption()">
          @if (clickable()) { <span class="sr-only" [id]="hintId">{{ t('table.rowHint') }}</span> }
          <table>
            <caption class="sr-only">{{ caption() }}</caption>
            <thead><tr>@for (c of columns(); track c.key) { <th scope="col" [class.num]="c.num">@if (c.hideLabel) { <span class="sr-only">{{ c.label }}</span> } @else { {{ c.label }} }</th> }</tr></thead>
            <tbody [class.cascade]="cascade()">
              @for (r of rows(); track $index; let i = $index) {
                <tr [style.--i]="i < max ? i : null" [attr.tabindex]="clickable() ? 0 : null" [attr.aria-describedby]="clickable() ? hintId : null" [class.click]="clickable()"
                  (click)="rowPressed($event, r)" (keydown.enter)="key($event, r)" (keydown.space)="key($event, r)">
                  @for (c of columns(); track c.key) {
                    <td [class.num]="c.num" [class.act]="c.actions">
                      @if (cell(); as tpl) { <ng-container [ngTemplateOutlet]="tpl" [ngTemplateOutletContext]="{ $implicit: r, col: c }" /> } @else { {{ val(c, r) }} }
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <st-empty-state [title]="emptyTitle() || t('table.empty')" [description]="emptyText()" [help]="emptyHelp()"><ng-content select="[empty-action]" /></st-empty-state>
      }
    </st-skeleton>
  `,
  styles: `
    :host { display: block; }
    .tools { display: flex; justify-content: flex-end; margin-bottom: var(--sp-2); }
    /* Scroll hint: shadows appear on the edge that has hidden columns (covers move with the content, shadows stay). */
    .scroll {
      --cover: var(--bg); overflow-x: auto;
      background:
        linear-gradient(to right, var(--cover) 40%, transparent) left / 2.5rem 100% no-repeat local,
        linear-gradient(to left, var(--cover) 40%, transparent) right / 2.5rem 100% no-repeat local,
        radial-gradient(farthest-side at 0 50%, var(--sh-c), transparent) left / 0.75rem 100% no-repeat scroll,
        radial-gradient(farthest-side at 100% 50%, var(--sh-c), transparent) right / 0.75rem 100% no-repeat scroll;
    }
    :host-context(.card) .scroll { --cover: var(--surface); }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-15); }
    th { text-align: left; font-size: var(--fs-13); font-weight: 500; color: var(--text-2); padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--border); white-space: nowrap; }
    td { padding: var(--sp-3); border-bottom: 1px solid var(--border); }
    /* Label column (paths, URLs, ids) may break anywhere so narrow cards keep their numeric columns in view. */
    td:first-child:not(.num) { overflow-wrap: anywhere; min-width: 9ch; }
    td.num { white-space: nowrap; }
    @media (max-width: 480px) { th, td { padding-inline: var(--sp-2); } } /* phones: denser rows keep more columns in view */
    tr:last-child td { border-bottom: 0; }
    :host-context(.card) :is(th, td):first-child { padding-left: 0; }
    :host-context(.card) :is(th, td):last-child { padding-right: 0; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    td.act { text-align: right; white-space: nowrap; }
    /* the cell's content comes from the page's template, so its elements do not carry this component's scope: ::ng-deep */
    td.act ::ng-deep > * { opacity: 0; transition: opacity var(--dur-fast) var(--ease); }
    tr:hover td.act ::ng-deep > *, tr:focus-within td.act ::ng-deep > *, tr:focus-visible td.act ::ng-deep > * { opacity: var(--act-on, 1); }
    /* a disabled or loading kit button keeps its reduced look once revealed (st-button: .5 and .7) */
    td.act ::ng-deep > :is([disabled], [aria-disabled='true']) { --act-on: 0.5; } td.act ::ng-deep > .loading { --act-on: 0.7; }
    /* any-pointer: a touchscreen laptop has a hovering mouse as primary pointer but can still be touched */
    @media (hover: none), (any-pointer: coarse) { td.act ::ng-deep > * { opacity: var(--act-on, 1); } }
    tr.click { cursor: pointer; } tr.click:hover td, tr.click:focus-visible td { background: var(--surface-2); }
    tr.click:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
    .cascade tr[style*='--i'] { animation: st-rise-in var(--dur-standard) var(--ease) backwards; animation-delay: calc(var(--i) * 20ms); }
  `,
})
export class Table<T = any> {
  readonly columns = input.required<Column<T>[]>();
  readonly rows = input.required<T[]>();
  readonly loading = input(false);
  readonly caption = input('');
  readonly clickable = input(false);
  readonly emptyTitle = input('');
  readonly emptyText = input('');
  readonly emptyHelp = input<GuideSlug | ''>('');
  readonly csvName = input('');
  readonly rowClick = output<T>();
  protected readonly cell = contentChild<TemplateRef<unknown>>('stCell');
  private readonly i18n = inject(I18n);
  private readonly toasts = inject(Toasts);
  protected readonly t = this.i18n.t;
  protected readonly dl = Download;
  protected readonly max = CASCADE_ROWS;
  protected readonly hintId = `st-table-hint-${tableUid++}`;
  protected readonly cascade = signal(false);
  private had = false;

  constructor() {
    effect(() => {
      const n = this.rows().length;
      untracked(() => {
        if (n && !this.had) { this.cascade.set(true); setTimeout(() => this.cascade.set(false), CASCADE_ROWS * CASCADE_STEP_MS + 300); }
        this.had = n > 0;
      });
    });
  }

  protected val(c: Column<T>, r: T): unknown { return c.value ? c.value(r) : (r as any)[c.key]; }

  /** A click on a link, button or field inside a cell belongs to that control: it must not also open the row. */
  protected rowPressed(e: Event, r: any): void {
    if (!this.clickable()) return;
    const hit = (e.target as Element | null)?.closest?.('a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"]');
    if (hit && hit !== e.currentTarget && (e.currentTarget as Element).contains(hit)) return;
    this.rowClick.emit(r);
  }

  /** Enter/Space on the row itself only: a button or select inside the row keeps its own keys. */
  protected key(e: Event, r: any): void {
    if (!this.clickable() || e.target !== e.currentTarget) return;
    e.preventDefault(); this.rowClick.emit(r);
  }

  protected exportCsv(): void {
    // BOM: without it Excel reads the UTF-8 accents as Windows-1252 (é -> Ã©).
    try {
      const csv = toCsv(this.columns(), this.rows(), this.i18n.lang() === 'fr' ? ';' : ',');
      const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `${this.csvName()}.csv`, hidden: true });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000); // not at once: the download may not have read the blob yet
    } catch { this.toasts.show(this.i18n.t('table.exportFailed'), 'error'); }
  }
}
