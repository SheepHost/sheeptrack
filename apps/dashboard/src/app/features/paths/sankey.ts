import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, signal, viewChild } from '@angular/core';
import { PathLink, PathNode } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { sankeyLayout } from './sankey.logic';

const LABEL_W = 190, H = 360; // room for a 24-char label + its count on the last column

/** Flow diagram (hand-made SVG Sankey). Nodes are focusable; hovering or focusing one highlights its flows. */
@Component({
  selector: 'st-sankey',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="wrap" #wrap>
      <svg [attr.width]="w()" [attr.height]="lay().height + 8" role="group" [attr.aria-label]="label()">
        @for (l of lay().links; track $index) {
          <path [attr.d]="l.d" [attr.stroke-width]="l.w" class="link" [class.on]="active() === l.source || active() === l.target" [class.dim]="active() !== null && active() !== l.source && active() !== l.target" />
        }
        @for (n of lay().nodes; track n.id) {
          <g class="node" tabindex="0" role="img" [attr.aria-label]="n.path + ': ' + i18n.number(n.sessions)" (pointerenter)="active.set(n.id)" (pointerleave)="active.set(null)" (focus)="active.set(n.id)" (blur)="active.set(null)">
            <rect [attr.x]="n.x" [attr.y]="n.y" width="10" [attr.height]="n.h" rx="2" />
            <text [attr.x]="n.x + 16" [attr.y]="n.y + Math.min(n.h / 2, 14) + 4">{{ short(n.path) }} <tspan class="num cnt">{{ i18n.number(n.sessions) }}</tspan></text>
          </g>
        }
      </svg>
    </div>
  `,
  styles: `
    :host { display: block; min-width: 0; } .wrap { overflow-x: auto; }
    .link { fill: none; stroke: var(--accent, var(--series-3)); opacity: .22; transition: opacity 100ms linear; }
    .link.on { opacity: .6; } .link.dim { opacity: .08; }
    .node rect { fill: var(--accent, var(--series-3)); } .node { outline: none; cursor: default; } .node:focus-visible rect { stroke: var(--focus); stroke-width: 2; }
    text { fill: var(--text); font-size: 12px; paint-order: stroke; stroke: var(--surface); stroke-width: 3px; stroke-linejoin: round; } .cnt { fill: var(--text-2); }
  `,
})
export class Sankey {
  readonly nodes = input.required<PathNode[]>();
  readonly links = input.required<PathLink[]>();
  readonly label = input('');
  protected readonly i18n = inject(I18n);
  protected readonly Math = Math;
  protected readonly h = H;
  private readonly wrap = viewChild.required<ElementRef<HTMLElement>>('wrap');
  private readonly avail = signal(640);
  protected readonly active = signal<string | null>(null);
  private readonly cols = computed(() => new Set(this.nodes().map((n) => n.step)).size);
  /** at least 150px per column so labels stay readable; the wrapper scrolls on phones */
  protected readonly w = computed(() => Math.max(this.avail(), this.cols() * 170));
  protected readonly lay = computed(() => sankeyLayout(this.nodes(), this.links(), this.w(), H, 10, 8, LABEL_W));
  protected short = (p: string) => (p.length > 24 ? p.slice(0, 23) + '…' : p);

  constructor() {
    const destroy = inject(DestroyRef); // inject() is not allowed inside the afterNextRender callback (NG0203)
    afterNextRender(() => {
      const el = this.wrap().nativeElement, ro = new ResizeObserver(() => this.avail.set(Math.max(280, Math.floor(el.clientWidth))));
      ro.observe(el);
      destroy.onDestroy(() => ro.disconnect());
    });
  }
}
