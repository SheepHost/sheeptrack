import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, TemplateRef, computed, contentChild, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Download } from 'lucide-angular';
import { I18n } from '../core/i18n';
import { Button } from './button';
import { EmptyState } from './empty-state';
import { Icon } from './icon';
import { Skeleton } from './skeleton';

export interface Column<T = any> { key: string; label: string; num?: boolean; value?: (row: T) => string | number }
export const CASCADE_ROWS = 8, CASCADE_STEP_MS = 20;

export function toCsv(cols: Column[], rows: any[]): string {
  const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const cell = (c: Column, r: any) => (c.value ? c.value(r) : r[c.key]);
  return [cols.map((c) => esc(c.label)).join(','), ...rows.map((r) => cols.map((c) => esc(cell(c, r))).join(','))].join('\n');
}

/**
 * Airy data table. First 8 rows cascade in (20ms apart) the first time data arrives, then nothing animates (scroll stays calm).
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
          <table>
            <caption class="sr-only">{{ caption() }}</caption>
            <thead><tr>@for (c of columns(); track c.key) { <th scope="col" [class.num]="c.num">{{ c.label }}</th> }</tr></thead>
            <tbody [class.cascade]="cascade()">
              @for (r of rows(); track $index; let i = $index) {
                <tr [style.--i]="i < max ? i : null" [attr.tabindex]="clickable() ? 0 : null" [class.click]="clickable()"
                  (click)="clickable() && rowClick.emit(r)" (keydown.enter)="clickable() && rowClick.emit(r)">
                  @for (c of columns(); track c.key) {
                    <td [class.num]="c.num">
                      @if (cell(); as tpl) { <ng-container [ngTemplateOutlet]="tpl" [ngTemplateOutletContext]="{ $implicit: r, col: c }" /> } @else { {{ val(c, r) }} }
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <st-empty-state [title]="emptyTitle() || t('table.empty')"><ng-content select="[empty-action]" /></st-empty-state>
      }
    </st-skeleton>
  `,
  styles: `
    :host { display: block; }
    .tools { display: flex; justify-content: flex-end; margin-bottom: var(--sp-2); }
    .scroll { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); box-shadow: var(--elev-1); }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-13); }
    th { text-align: left; font-weight: 560; color: var(--text-2); padding: var(--sp-3) var(--sp-4); border-bottom: 1px solid var(--border); white-space: nowrap; }
    td { padding: var(--sp-3) var(--sp-4); border-bottom: 1px solid var(--border); font-size: var(--fs-15); }
    tr:last-child td { border-bottom: 0; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    tr.click { cursor: pointer; } tr.click:hover td, tr.click:focus-visible td { background: var(--surface-2); }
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
  readonly csvName = input('');
  readonly rowClick = output<T>();
  protected readonly cell = contentChild<TemplateRef<unknown>>('stCell');
  protected readonly t = inject(I18n).t;
  protected readonly dl = Download;
  protected readonly max = CASCADE_ROWS;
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

  protected exportCsv(): void {
    const url = URL.createObjectURL(new Blob([toCsv(this.columns(), this.rows())], { type: 'text/csv' }));
    Object.assign(document.createElement('a'), { href: url, download: `${this.csvName()}.csv` }).click();
    URL.revokeObjectURL(url);
  }
}
