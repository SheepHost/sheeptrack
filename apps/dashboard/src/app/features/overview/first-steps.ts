import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Check } from 'lucide-angular';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, Icon } from '../../ui';
import { SettingsApi } from '../settings/settings.api';
import { hasEvents } from '../settings/settings.logic';

const POLL_MS = 10_000, GIVE_UP_MS = 15 * 60_000;

/**
 * Overview of a project that never received anything: where the installation stands and what is left to do, instead of an empty page.
 * Looks for the first event while it is on screen (paused when the tab is hidden), so the overview fills in by itself.
 */
@Component({
  selector: 'st-first-steps',
  imports: [Button, Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card" aria-labelledby="first-steps">
      <h2 id="first-steps">{{ t('first.title') }}</h2>
      <ol role="list">
        <li class="done"><span class="n"><st-icon [icon]="check" [size]="16" /></span>
          <div><h3>{{ t('first.project') }}<span class="sr-only"> ({{ t('first.done') }})</span></h3><p class="muted">{{ sites() || t('first.projectNoSite') }}</p></div></li>
        <li aria-current="step"><span class="n" aria-hidden="true">2</span>
          <div><h3>{{ t('first.install') }}</h3><p class="muted">{{ t('first.installHint') }}</p>
            <div class="row"><a st-button variant="primary" routerLink="/settings/install" [queryParams]="filters.params()">{{ t('first.installBtn') }}</a>
              <a class="guide" [routerLink]="['/help', 'installer-sdk-web']">{{ t('help.readGuide') }}</a></div></div></li>
        <li><span class="n" aria-hidden="true">3</span>
          <div><h3>{{ t('first.visit') }}</h3><p class="muted">{{ t('first.visitHint') }}</p></div></li>
      </ol>
    </section>
  `,
  styles: `
    .card { max-width: 720px; display: grid; gap: var(--sp-5); padding: var(--sp-6); }
    ol { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-5); }
    li { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--sp-3); }
    li > div { display: grid; gap: var(--sp-1); } h3 { font-size: var(--fs-14); line-height: 1.75rem; font-weight: 650; } p { margin: 0; max-width: 60ch; text-wrap: pretty; overflow-wrap: anywhere; }
    .n { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; border-radius: 50%; border: 1px solid var(--border-strong); font-size: var(--fs-13); font-weight: 600; font-variant-numeric: tabular-nums; }
    .done .n { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2) var(--sp-4); margin-top: var(--sp-2); }
    .guide { color: var(--primary-text); font-weight: 600; font-size: var(--fs-13); display: inline-flex; align-items: center; min-height: var(--hit); }
    @media (max-width: 600px) { .card { padding: var(--sp-4); } }
  `,
})
export class FirstSteps {
  protected readonly t = inject(I18n).t;
  protected readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  private readonly api = inject(SettingsApi);
  protected readonly check = Check;
  /** The first event of the project came in. */
  readonly arrived = output<void>();
  protected readonly sites = computed(() => (this.ws.project()?.allowedOrigins ?? []).map((o) => o.replace(/^https?:\/\//, '')).join(', '));

  constructor() {
    const started = Date.now();
    let busy = false;
    const timer = setInterval(() => {
      if (Date.now() - started > GIVE_UP_MS) return clearInterval(timer);
      const id = this.ws.project()?.id;
      if (document.hidden || busy || !id) return;
      busy = true;
      firstValueFrom(this.ws.can('view_personal_data') ? this.api.events(id) : this.api.eventNames(id))
        .then((body) => { if (hasEvents(body) && !gone) { clearInterval(timer); this.arrived.emit(); } }, () => { /* tried again at the next tick */ })
        .finally(() => { busy = false; });
    }, POLL_MS);
    let gone = false;
    inject(DestroyRef).onDestroy(() => { gone = true; clearInterval(timer); });
  }
}
