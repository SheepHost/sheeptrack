import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Button, Toasts } from '../../ui';
import { parseMarkdown } from './markdown';

/** Fenced code with a copy button. */
@Component({
  selector: 'st-code-block',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pre tabindex="0" [attr.aria-label]="lang() || null"><code>{{ text() }}</code></pre>
    <button st-button size="sm" variant="secondary" type="button" (click)="toasts.copy(text(), 'help.copied')" [attr.aria-label]="t('help.copyCode')">{{ t('help.copy') }}</button>
  `,
  styles: `
    :host { position: relative; display: block; }
    pre { margin: 0; padding: var(--sp-3) var(--sp-4); padding-right: 5.5rem; background: var(--surface-2); border: 1px solid var(--border); border-radius: var(--r-control);
      overflow-x: auto; white-space: pre; line-height: 1.5; }
    button { position: absolute; top: var(--sp-2); right: var(--sp-2); min-height: 28px; }
    /* phones: a touch-size button is taller than a line of code and would hide the end of it, so it goes under the block */
    @media (max-width: 560px) { :host { display: grid; gap: var(--sp-1); } pre { padding-right: var(--sp-4); } button { position: static; justify-self: end; } }
  `,
})
export class CodeBlock {
  readonly text = input.required<string>();
  readonly lang = input('');
  protected readonly t = inject(I18n).t;
  protected readonly toasts = inject(Toasts);
}

/** Renders a guide body from the parsed tree with Angular bindings only: text is always escaped, links come from `safeLink`. */
@Component({
  selector: 'st-md',
  imports: [NgTemplateOutlet, RouterLink, CodeBlock],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #inl let-nodes>
      @for (n of nodes; track $index) {
        @switch (n.k) {
          @case ('code') { <code>{{ n.v }}</code> }
          @case ('b') { <strong><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: n.c }" /></strong> }
          @case ('a') {
            @if (n.internal) { <a [routerLink]="tree(n.href)">{{ n.v }}</a> }
            @else { <a [href]="n.href" target="_blank" rel="noopener noreferrer">{{ n.v }}<span class="sr-only"> {{ t('help.newTab') }}</span></a> }
          }
          @default { <ng-container>{{ n.v }}</ng-container> }
        }
      }
    </ng-template>
    @for (b of blocks(); track $index) {
      @switch (b.k) {
        @case ('p') { <p><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: b.c }" /></p> }
        @case ('h') {
          @switch (b.level + (nested() ? 1 : 0)) {
            @case (1) { <h1><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: b.c }" /></h1> }
            @case (2) { <h2><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: b.c }" /></h2> }
            @case (3) { <h3><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: b.c }" /></h3> }
            @default { <h4><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: b.c }" /></h4> }
          }
        }
        @case ('table') {
          <div class="tbl" tabindex="0" role="group" [attr.aria-label]="t('help.table')"><table>
            <thead><tr>@for (c of b.head; track $index) { <th scope="col"><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: c }" /></th> }</tr></thead>
            <tbody>@for (r of b.rows; track $index) { <tr>@for (c of r; track $index) { <td><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: c }" /></td> }</tr> }</tbody>
          </table></div>
        }
        @case ('ul') { <ul>@for (it of b.items; track $index) { <li><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: it }" /></li> }</ul> }
        @case ('ol') { <ol [attr.start]="b.start ?? null">@for (it of b.items; track $index) { <li><ng-container [ngTemplateOutlet]="inl" [ngTemplateOutletContext]="{ $implicit: it }" /></li> }</ol> }
        @case ('pre') { <st-code-block [text]="b.v" [lang]="b.lang" /> }
      }
    }
  `,
  styles: `
    :host { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-3); }
    p, ul, ol { margin: 0; } ul, ol { padding-left: 1.4em; display: grid; gap: var(--sp-1); }
    code { padding: 1px 5px; background: var(--surface-2); border: 1px solid var(--border); border-radius: 4px; overflow-wrap: anywhere; }
    a, p, li { overflow-wrap: anywhere; }
    h1, h2, h3, h4 { margin: 0; } h2:not(:first-child), h3:not(:first-child) { margin-top: var(--sp-3); }
    .tbl { overflow-x: auto; } table { border-collapse: collapse; width: 100%; font-size: var(--fs-13); }
    th, td { padding: var(--sp-2) var(--sp-3); text-align: left; vertical-align: top; border-bottom: 1px solid var(--border); } th { font-weight: 600; }
  `,
})
export class Markdown {
  readonly source = input.required<string>();
  /** The page already has its own title: `#` becomes an h2, and so on. */
  readonly nested = input(false);
  protected readonly blocks = computed(() => parseMarkdown(this.source()));
  protected readonly t = inject(I18n).t;
  private readonly router = inject(Router);
  private readonly filters = inject(GlobalFilters);

  /** Internal links keep the current project and period unless the link sets its own query. */
  protected tree(href: string) {
    const t = this.router.parseUrl(href);
    t.queryParams = { ...this.filters.params(), ...t.queryParams };
    return t;
  }
}
