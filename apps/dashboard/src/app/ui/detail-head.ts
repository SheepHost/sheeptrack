import { ChangeDetectionStrategy, Component, ViewEncapsulation, input } from '@angular/core';
import { Params, RouterLink } from '@angular/router';
import { ChevronLeft } from 'lucide-angular';
import { Icon } from './icon';

/**
 * Back link of a detail page: a chevron and the list's name in the accent, no underline. Placed as the first child of `.page`, above
 * `st-detail-head`; it pulls the title up (negative bottom margin) so the pair reads as one block whatever the page gap.
 * Outside any skeleton, so the way back is there while the record loads or fails.
 */
@Component({
  selector: 'st-back-link',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<a [routerLink]="link()" [queryParams]="query()"><st-icon [icon]="chevron" [size]="16" /><span>{{ label() }}</span></a>`,
  styles: `
    :host { display: block; justify-self: start; margin-bottom: calc(var(--sp-3) * -1); }
    a { display: inline-flex; align-items: center; gap: 2px; min-height: var(--hit); margin-left: -4px; padding-right: var(--sp-2); border-radius: var(--r-control);
      color: var(--primary-text); font-size: var(--fs-15); line-height: var(--lh-15); letter-spacing: var(--track-15); font-weight: 500; text-decoration: none; }
    a:hover { text-decoration: none; color: var(--primary-hover); }
    a:hover span { text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 0.18em; }
  `,
})
export class BackLink {
  readonly link = input.required<string | unknown[]>();
  readonly query = input<Params | null>(null);
  readonly label = input.required<string>();
  protected readonly chevron = ChevronLeft;
}

/**
 * Header of every detail page (session, dashboard, cohort, flag, error, experiment): the record's name at display size, flush with the
 * page column, actions on the title's line at the right, then a meta line in --text-2 and an optional description.
 * Slots: the title (`h1`, or any element marked `dh-title`, e.g. the dashboard's rename field), `[dh-actions]`, `[dh-meta]`, and the rest
 * (description) under the meta line. Global styles (no encapsulation) because every slot is projected content.
 */
@Component({
  selector: 'st-detail-head',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="dh-top"><div class="dh-title"><ng-content select="h1, [dh-title]" /></div><ng-content select="[dh-actions]" /></div>
    <ng-content select="[dh-meta]" />
    <ng-content />
  `,
  styles: `
    st-detail-head { display: grid; gap: var(--sp-2); min-width: 0; }
    st-detail-head > .dh-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3) var(--sp-4); flex-wrap: wrap; min-width: 0; }
    st-detail-head .dh-title { flex: 1 1 20ch; min-width: 0; }
    st-detail-head .dh-title > h1 { margin: 0; overflow-wrap: anywhere; }
    st-detail-head [dh-actions] { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
    /* An editable title (the dashboard's rename field) cannot wrap: below 1200px it takes its own line and the actions go under it. */
    @media (max-width: 1200px) { st-detail-head .dh-title:has(> input) { flex-basis: 100%; } }
    /* Phones: a row of buttons becomes two equal columns; an odd last button takes the full row instead of hanging alone at the left. */
    @media (max-width: 480px) {
      /* buttons share the row and grow to fill it; a long label takes a row of its own instead of spilling */
      st-detail-head [dh-actions]:not(:has(> :not([st-button]))) { width: 100%; display: flex; flex-wrap: wrap; }
      st-detail-head [dh-actions]:not(:has(> :not([st-button]))) > [st-button] { flex: 1 1 auto; }
    }
    st-detail-head > [dh-meta] { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-1) var(--sp-3); margin: 0; min-width: 0;
      color: var(--text-2); font-size: var(--fs-14); line-height: var(--lh-14); letter-spacing: var(--track-14); }
    st-detail-head > :not(.dh-top):not([dh-meta]) { margin: 0; max-width: 72ch; color: var(--text-2); }
  `,
})
export class DetailHead {}
