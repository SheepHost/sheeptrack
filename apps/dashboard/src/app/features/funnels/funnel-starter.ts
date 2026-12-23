import { ChangeDetectionStrategy, Component, computed, effect, inject, output, signal } from '@angular/core';
import { AnalyticsApi } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button } from '../../ui';
import { eventLabel } from '../analytics-shared/parts';

/**
 * Funnels to start from, built with the project's own events. `names` come most frequent first (see `eventNames`), which is the order people
 * usually go through them: each step loses some of them. Automatic events (`$...`) are left out. At most two ideas: the whole way, then its two ends.
 */
export function starterFunnels(names: readonly string[]): string[][] {
  const own = [...new Set(names.map((n) => n.trim()))].filter((n) => n && !n.startsWith('$')).slice(0, 4);
  if (!own.length) return [];
  const whole = ['$pageview', ...own];
  return own.length === 1 ? [whole] : [whole, ['$pageview', own[own.length - 1]]];
}

/** Shown while the funnel has fewer than two steps: one click fills the editor. Renders nothing for a project without events of its own. */
@Component({
  selector: 'st-funnel-starter',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ideas().length) {
      <p class="muted small">{{ t('funnels.starter') }}</p>
      <ul>
        @for (steps of ideas(); track $index) {
          <li><button st-button variant="secondary" type="button" (click)="chosen.emit(steps)">{{ label(steps) }}</button></li>
        }
      </ul>
    }
  `,
  styles: [`
    :host { display: grid; justify-items: center; gap: var(--sp-2); max-width: 100%; } :host:empty { display: none; }
    ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; justify-content: center; gap: var(--sp-2); max-width: 100%; }
    li { max-width: 100%; } button { max-width: 100%; height: auto; min-height: var(--hit); white-space: normal; overflow-wrap: anywhere; }
  `],
})
export class FunnelStarter {
  readonly chosen = output<string[]>();
  protected readonly t = inject(I18n).t;
  private readonly api = inject(AnalyticsApi);
  private readonly ws = inject(Workspace);
  private readonly names = signal<string[]>([]);
  protected readonly ideas = computed(() => starterFunnels(this.names()));
  protected readonly label = (steps: string[]) => steps.map((s) => eventLabel(this.t, s)).join(' → ');

  constructor() {
    effect((onCleanup) => {
      const p = this.ws.project()?.id;
      this.names.set([]);
      if (!p) return;
      let live = true;
      onCleanup(() => { live = false; });
      void this.api.eventNames(p).then((n) => { if (live) this.names.set(n); });
    });
  }
}
