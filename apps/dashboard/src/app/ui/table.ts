import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, TemplateRef, computed, contentChild, effect, inject, input, output, signal, untracked } from '@angular/core';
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
/** `wrap: 'anywhere'`: the cell may break inside a word (paths, URLs, ids); other label cells only break between words. */
/** `narrow: 'hide'`: the column is left out when the table is 480px wide or less (secondary details that the page shows elsewhere);
 *  `narrow: 'hide-md'`: already at 1000px or less (a wide table next to the sidebar). */
/** `nowrap`: the cell stays on one line (dates, devices): the table scrolls instead of squashing it. */
export interface Column<T = any> {
  key: string; label: string; num?: boolean; hideLabel?: boolean; actions?: boolean; value?: (row: T) => string | number;
  wrap?: 'anywhere'; narrow?: 'hide' | 'hide-md'; nowrap?: boolean;
}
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
 * 40px rows split by hairlines, --hover with rounded ends on hover, a quiet 12px header, numeric columns right-aligned and tabular.
 * Inside a .card the cell text aligns with the card title.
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
        <div class="scroll" tabindex="0" [attr.aria-label]="caption()" [class.cq]="narrowAware()">
          @if (clickable()) { <span class="sr-only" [id]="hintId">{{ t('table.rowHint') }}</span> }
          <table [class.stacked]="stack()">
            <caption class="sr-only">{{ caption() }}</caption>
            <thead><tr>@for (c of columns(); track c.key) { <th scope="col" [class.num]="c.num" [class.hide-narrow]="c.narrow === 'hide'" [class.hide-md]="c.narrow === 'hide-md'">@if (c.hideLabel) { <span class="sr-only">{{ c.label }}</span> } @else { {{ c.label }} }</th> }</tr></thead>
            <tbody [class.cascade]="cascade()">
              @for (r of rows(); track $index; let i = $index) {
                <tr [style.--i]="i < max ? i : null" [attr.tabindex]="clickable() ? 0 : null" [attr.aria-describedby]="clickable() ? hintId : null" [class.click]="clickable()"
                  (click)="rowPressed($event, r)" (keydown.enter)="key($event, r)" (keydown.space)="key($event, r)">
                  @for (c of columns(); track c.key; let ci = $index) {
                    <td [class.num]="c.num" [class.act]="c.actions" [class.any]="c.wrap === 'anywhere'" [class.nw]="c.nowrap" [class.hide-narrow]="c.narrow === 'hide'" [class.hide-md]="c.narrow === 'hide-md'"
                      [attr.data-label]="stack() && ci > 0 && c.label && !c.hideLabel && !c.actions ? c.label : null">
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
      /* containing block for the sr-only labels: without it their absolute boxes escape the scroller and widen the page on phones */
      position: relative;
      background:
        linear-gradient(to right, var(--cover) 40%, transparent) left / 2.5rem 100% no-repeat local,
        linear-gradient(to left, var(--cover) 40%, transparent) right / 2.5rem 100% no-repeat local,
        radial-gradient(farthest-side at 0 50%, var(--sh-c), transparent) left / 0.75rem 100% no-repeat scroll,
        radial-gradient(farthest-side at 100% 50%, var(--sh-c), transparent) right / 0.75rem 100% no-repeat scroll;
    }
    /* Inside a .card the scroller is pulled out by one cell padding: the cell text still lines up with the card title,
       and the row hover gets room to round its ends instead of touching the text. */
    :host-context(.card) .scroll { --cover: var(--surface); margin-inline: calc(var(--sp-3) * -1); }
    /* separate, not collapse: cells ignore border-radius in the collapsing model, and the hover needs rounded row ends */
    table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: var(--fs-14); letter-spacing: var(--track-14); }
    th { height: 32px; text-align: left; font-size: var(--fs-12); letter-spacing: var(--track-12); font-weight: 500; color: var(--text-2); padding: 0 var(--sp-3); border-bottom: 1px solid var(--border); white-space: nowrap; }
    /* 40px rows (taller when a cell wraps or holds two lines). The hairline is a 1px background line, so the rounded row ends inset it slightly. */
    td { height: 40px; padding: var(--sp-2) var(--sp-3); background: linear-gradient(var(--border), var(--border)) bottom / 100% 1px no-repeat;
      transition: background-color var(--dur-instant) var(--ease); }
    /* Label column: names break between words only (a word split mid-syllable reads as broken). Columns of paths, URLs or ids
       (wrap: 'anywhere') may break anywhere, so narrow cards keep their numeric columns in view. */
    td:first-child:not(.num) { overflow-wrap: break-word; min-width: 12ch; font-weight: 500; }
    td.any { overflow-wrap: anywhere; } td.any:first-child { min-width: 9ch; }
    td.num, td.nw { white-space: nowrap; }
    @media (max-width: 480px) { th, td { padding-inline: var(--sp-2); } :host-context(.card) .scroll { margin-inline: calc(var(--sp-2) * -1); } } /* phones: denser rows keep more columns in view */
    /* Narrow-aware tables (a column marked narrow: 'hide', or [stack]) query their own width, not the window's: a half-width card on a desktop counts as narrow. */
    .cq { container: st-table / inline-size; }
    @container st-table (max-width: 1000px) { .hide-md { display: none; } }
    @container st-table (max-width: 480px) { .hide-narrow { display: none; } }
    /* [stack]: under 560px each row becomes a small block (the first cell as its title, the other cells as "Label value" lines, the row actions last),
       so names are not squeezed into a sliver and the actions are not pushed off screen. The header stays for screen readers. */
    @container st-table (max-width: 560px) {
      .stacked thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
      .stacked, .stacked tbody { display: block; }
      .stacked tr { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px var(--sp-3); padding: var(--sp-3) var(--sp-2);
        border-radius: var(--r-control); background: linear-gradient(var(--border), var(--border)) bottom / 100% 1px no-repeat; }
      .stacked tr:last-child { background-image: none; }
      .stacked td { display: block; height: auto; min-width: 0; padding: 0; background: none; text-align: left; border-radius: 0; }
      .stacked td:first-child { flex: 1 1 100%; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
      .stacked td:not(:first-child) { font-size: var(--fs-13); line-height: var(--lh-13); letter-spacing: var(--track-13); }
      .stacked td[data-label]::before { content: attr(data-label); margin-inline-end: var(--sp-1); color: var(--text-2); }
      .stacked td[data-label]:empty { display: none; } /* a label with nothing after it */
      .stacked td.act { flex: 1 1 100%; display: flex; flex-wrap: wrap; gap: var(--sp-2); padding-top: var(--sp-1); white-space: normal; }
      .stacked tbody tr:hover td { background: none; } .stacked tbody tr:hover { background-color: var(--hover); }
      .stacked tr.click:focus-visible td { background: none; }
    }
    tr:last-child td { background-image: none; }
    /* Row hover: --hover laid over the surface, rounded row ends; the hovered row drops its own hairline */
    tbody tr:hover td { background-color: var(--hover); background-image: none; }
    /* Inline bar for a numeric cell (stCell template): <span class="st-bar" [style.width.px]="..."></span> before the number. Accent, decorative. */
    td ::ng-deep .st-bar { display: inline-block; height: 4px; border-radius: 2px; background: var(--primary-text); opacity: 0.55; vertical-align: middle; margin-inline-end: 10px; }
    tbody td:first-child { border-start-start-radius: var(--r-control); border-end-start-radius: var(--r-control); }
    tbody td:last-child { border-start-end-radius: var(--r-control); border-end-end-radius: var(--r-control); }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    td.act { text-align: right; white-space: nowrap; }
    /* the cell's content comes from the page's template, so its elements do not carry this component's scope: ::ng-deep */
    td.act ::ng-deep > * { opacity: 0; transition: opacity var(--dur-fast) var(--ease); }
    tr:hover td.act ::ng-deep > *, tr:focus-within td.act ::ng-deep > *, tr:focus-visible td.act ::ng-deep > * { opacity: var(--act-on, 1); }
    /* a disabled or loading kit button keeps its reduced look once revealed (st-button: .5 and .7) */
    td.act ::ng-deep > :is([disabled], [aria-disabled='true']) { --act-on: 0.5; } td.act ::ng-deep > .loading { --act-on: 0.7; }
    /* any-pointer: a touchscreen laptop has a hovering mouse as primary pointer but can still be touched */
    @media (hover: none), (any-pointer: coarse) { td.act ::ng-deep > * { opacity: var(--act-on, 1); } }
    tr.click { cursor: pointer; } tr.click:focus-visible td { background-color: var(--hover); }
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
  /** Rows turn into stacked blocks when the table is 560px wide or less (lists whose rows carry actions or long names: members, keys, playlists...). */
  readonly stack = input(false);
  readonly rowClick = output<T>();
  protected readonly narrowAware = computed(() => this.stack() || this.columns().some((c) => !!c.narrow));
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
      this.toasts.show(this.i18n.t('table.exported', { file: a.download }), 'success');
    } catch { this.toasts.show(this.i18n.t('table.exportFailed'), 'error'); }
  }
}
