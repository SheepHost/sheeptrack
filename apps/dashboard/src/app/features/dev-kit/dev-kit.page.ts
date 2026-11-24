import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Plus } from 'lucide-angular';
import { Connectivity } from '../../core/api';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { PreferencesSheet } from '../../shell/preferences-sheet';
import { Serie, SeriesChart } from '../analytics-shared/series-chart';
import { Badge, Button, CommandPalette, Commands, ConfirmSheet, DateRange, DateRangePicker, EmptyState, Icon, Input, Logo, SegmentedControl, Select, Sheet, Skeleton, Stat, Table, Toasts, Toggle } from '../../ui';

const DAYS = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}`);
const wave = (n: number, a: number, p: number) => Array.from({ length: n }, (_, i) => Math.round(a * (1.4 + Math.sin(i / p) + Math.cos(i / (p * 2.3)) * 0.4)));

/** Living style guide at /dev/kit - every kit component in its states. Used for reference screenshots. */
@Component({
  selector: 'st-dev-kit',
  imports: [Badge, Button, CommandPalette, ConfirmSheet, DateRangePicker, EmptyState, Icon, Input, Logo, PreferencesSheet, SegmentedControl, Select, SeriesChart, Sheet, Skeleton, Stat, Table, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head">
        <h1>SheepTrack UI kit</h1>
        <div class="row">
          <button st-button type="button" (click)="prefs.set(true)">{{ t('prefs.title') }}</button>
          <button st-button type="button" (click)="cmds.open.set(true)">Ctrl K</button>
        </div>
      </div>

      <section class="stack"><h2>Buttons &amp; badges</h2>
        <div class="row">
          <button st-button variant="primary" type="button">Primary</button>
          <button st-button type="button">Secondary</button>
          <button st-button variant="ghost" type="button">Ghost</button>
          <button st-button variant="danger" type="button">Danger</button>
          <button st-button variant="primary" type="button" [loading]="true">Loading</button>
          <button st-button type="button" disabled>Disabled</button>
          <button st-button type="button"><st-icon [icon]="plus" [size]="16" /> With icon</button>
        </div>
        <div class="row"><st-badge>neutral</st-badge><st-badge tone="primary">primary</st-badge><st-badge tone="success">success</st-badge>
          <st-badge tone="warning">warning</st-badge><st-badge tone="danger">danger</st-badge><st-badge tone="info">info</st-badge></div>
      </section>

      <section class="stack"><h2>Inputs, select, segmented, date range</h2>
        <div class="grid-cards">
          <st-input label="Name" placeholder="Landing page" [(value)]="text" />
          <st-input label="With error" [value]="'oops'" error="This value is not valid" />
          <st-select label="Environment" [options]="envs" [(value)]="env" />
        </div>
        <div class="row">
          <st-segmented label="Density" [options]="seg" [(value)]="density" />
          <st-date-range [(value)]="range" />
        </div>
      </section>

      <section class="stack"><h2>Toggle (spring 300 / 30)</h2>
        <div class="row">
          <label class="row"><st-toggle label="Free toggle" [(checked)]="on" /> Free</label>
          <label class="row"><st-toggle label="Production flag" [checked]="prod()" [intercept]="true" (requested)="confirmOpen.set(true)" /> Production (asks for confirmation)</label>
          <label class="row"><st-toggle label="Busy" [checked]="true" [busy]="true" /> Optimistic (opacity .7)</label>
        </div>
      </section>

      <section class="stack"><h2>Stats</h2>
        <div class="grid-cards">
          <div class="card"><st-stat label="Sessions" [value]="12840" [delta]="8" /></div>
          <div class="card"><st-stat label="Unique visitors" [value]="4312" [delta]="-3" /></div>
          <div class="card"><st-stat label="Conversion" [value]="3.4" suffix=" %" /></div>
        </div>
      </section>

      <section class="stack"><h2>Chart card</h2>
        <div class="row">
          <st-segmented label="Period" [options]="periods" [(value)]="period" />
          <button st-button type="button" (click)="reload()">Recompute</button>
        </div>
        <section class="card"><header class="card-head"><h3>Events per day</h3></header>
          <st-series-chart label="Events per day" [labels]="labels()" [series]="series()" [loading]="chartLoading()" /></section>
      </section>

      <section class="stack"><h2>Table &amp; skeleton</h2>
        <div class="row"><button st-button type="button" (click)="reloadTable()">Reload table</button></div>
        <st-table [columns]="cols" [rows]="rows()" [loading]="tableLoading()" caption="Sessions" csvName="sessions" [clickable]="true" />
        <st-skeleton [loading]="true" [lines]="3" />
      </section>

      <section class="stack"><h2>Empty state</h2>
        <div class="card"><st-empty-state title="No sessions yet" description="Install the snippet on your site to see sessions appear here."><button st-button variant="primary" type="button">Install</button></st-empty-state></div>
      </section>

      <section class="stack"><h2>Sheet, toast, offline, logo</h2>
        <div class="row">
          <button st-button type="button" (click)="sheet.set(true)">Open sheet</button>
          <button st-button type="button" (click)="toasts.show('Saved', 'success')">Toast</button>
          <button st-button type="button" (click)="toasts.show('Something failed', 'error')">Error toast</button>
          <button st-button type="button" (click)="net.offline.set(!net.offline())">Toggle offline banner</button>
          <button st-button type="button" (click)="logo.set(false); replay()">Replay logo</button>
          @if (logo()) { <st-logo [size]="48" [draw]="true" /> } @else { <st-logo [size]="48" /> }
        </div>
        <p class="small muted">Reduced motion: {{ settings.reducedMotion() ? 'on' : 'off' }}</p>
      </section>
    </div>

    <st-sheet [(open)]="sheet" title="Sheet"><p>Modal sheet on a native dialog: focus is trapped, Esc closes.</p>
      <ng-container sheet-actions><button st-button variant="primary" type="button" (click)="sheet.set(false)">Done</button></ng-container></st-sheet>
    <st-confirm-sheet [(open)]="confirmOpen" title="Change flag in production?" message="This takes effect for all users within 30 seconds." requireText="prod" [danger]="true" confirmLabel="Change" (confirmed)="prod.set(!prod())" />
    <st-preferences-sheet [(open)]="prefs" />
    <st-command-palette />
  `,
})
export class DevKitPage {
  protected readonly t = inject(I18n).t;
  protected readonly settings = inject(Settings);
  protected readonly toasts = inject(Toasts);
  protected readonly cmds = inject(Commands);
  protected readonly net = inject(Connectivity);
  protected readonly plus = Plus;
  protected readonly prefs = signal(false);
  protected readonly text = signal('');
  protected readonly env = signal('prod');
  protected readonly envs = [{ value: 'prod', label: 'Production' }, { value: 'dev', label: 'Development' }];
  protected readonly density = signal('comfortable');
  protected readonly seg = [{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }, { value: 'dense', label: 'Dense' }];
  protected readonly range = signal<DateRange>({ range: '7d', from: null, to: null });
  protected readonly on = signal(true);
  protected readonly prod = signal(false);
  protected readonly confirmOpen = signal(false);
  protected readonly sheet = signal(false);
  protected readonly logo = signal(false);

  constructor() {
    // The palette list is global: put it back when leaving, or Ctrl+K keeps offering these demo entries (which only show a toast) on every page.
    const before = this.cmds.list();
    inject(DestroyRef).onDestroy(() => this.cmds.list.set(before));
    this.cmds.list.set(['Overview', 'Sessions', 'Funnels', 'Feature flags'].map((label) => ({ id: label, label, group: 'Demo', run: () => this.toasts.show(label) })));
  }

  protected readonly period = signal('14');
  protected readonly periods = [{ value: '7', label: '7 d' }, { value: '14', label: '14 d' }, { value: '30', label: '30 d' }];
  protected readonly chartLoading = signal(false);
  protected readonly labels = computed(() => DAYS(+this.period()));
  protected readonly series = computed<Serie[]>(() => (this.chartLoading() ? [] : [{ name: 'Events', values: wave(+this.period(), 400, 3) }, { name: 'Sessions', values: wave(+this.period(), 140, 4.5) }]));

  protected readonly tableLoading = signal(false);
  protected readonly cols = [{ key: 'id', label: 'Session' }, { key: 'country', label: 'Country' }, { key: 'dur', label: 'Duration (s)', num: true }, { key: 'events', label: 'Events', num: true }];
  protected readonly rows = computed(() => (this.tableLoading() ? [] : Array.from({ length: 12 }, (_, i) => ({ id: `s_${1000 + i}`, country: ['FR', 'ES', 'DE', 'US'][i % 4], dur: 30 + i * 17, events: 12 + i * 5 }))));

  protected reload(): void { this.chartLoading.set(true); setTimeout(() => this.chartLoading.set(false), 1200); }
  protected reloadTable(): void { this.tableLoading.set(true); setTimeout(() => this.tableLoading.set(false), 900); }
  protected replay(): void { queueMicrotask(() => this.logo.set(true)); }
}
