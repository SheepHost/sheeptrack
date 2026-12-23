import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { firstValueFrom, map } from 'rxjs';
import { ProjectsApi } from '../../core/api';
import { AnalyticsApi } from '../../core/api-analytics';
import { Auth } from '../../core/auth';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Project } from '../../core/models';
import { Workspace } from '../../core/workspace';
import { LoadError } from '../observe/load-error';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Sheet } from '../../ui/sheet';
import { Skeleton } from '../../ui/skeleton';
import { Column, Table } from '../../ui/table';
import { Toasts } from '../../ui/toast';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { hasEvents, nameProblem, siteOrigin } from '../settings/settings.logic';
import { SettingsApi } from '../settings/settings.api';
import { starterDashboard } from '../dashboards/widget.logic';
import { HelpLink } from '../help/help-link';
import { ContractStatusStore } from '../legal/contract-status';

/** i18n key of a refused project creation: the contract to accept first, or the plan's project limit (429 "Project limit…"); anything else is generic. */
export const createErrorKey = (err: unknown): string =>
  err instanceof HttpErrorResponse && err.error?.error === 'dpa_required' ? 'projects.contractFirst'
  : err instanceof HttpErrorResponse && err.status === 429 && /project limit/i.test(String(err.error?.message ?? '')) ? 'projects.limitReached' : 'projects.failed';

@Component({
  selector: 'st-projects-page',
  imports: [HelpLink, LoadError, Table, Button, Sheet, Skeleton, Input, NgTemplateOutlet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #form>
      <form class="stack" (submit)="create($event)" novalidate>
        <st-input [label]="t('projects.name')" [required]="true" [(value)]="name" [error]="error()" [placeholder]="t('projects.namePlaceholder')" />
        <st-input [label]="t('projects.site')" inputmode="url" autocomplete="url" placeholder="www.example.com" [(value)]="site" [error]="siteError()" />
        <st-input [label]="t('projects.devSite')" inputmode="url" placeholder="localhost:5173" [(value)]="devSite" [error]="devError()" />
        <p class="muted small">{{ t('projects.siteHint') }}</p>
        <div class="row"><button st-button variant="primary" type="submit" [loading]="busy()">{{ t('projects.createAndInstall') }}</button></div>
      </form>
    </ng-template>

    <div class="page">
      @if (ws.loadError() && !rows().length) {
        <st-load-error (retry)="ws.refresh()" />
      } @else if (!ws.loading() && !rows().length) {
        <section class="card stack welcome" aria-labelledby="welcome-title">
          <h1 id="welcome-title">{{ t('welcome.title') }}</h1>
          <p class="muted">{{ t('welcome.lede') }}</p>
          <ol class="steps" [attr.aria-label]="t('welcome.steps')">
            <li class="now"><span class="n" aria-hidden="true">1</span>{{ t('welcome.step1') }}</li>
            <li><span class="n" aria-hidden="true">2</span>{{ t('welcome.step2') }}</li>
            <li><span class="n" aria-hidden="true">3</span>{{ t('welcome.step3') }}</li>
          </ol>
          @if (contract.pending()) { <st-skeleton [loading]="true" [lines]="3" /> }
          @else if (contract.beforeFirstProject()) {
            <div class="stack" data-test="contract-first">
              <p>{{ t('welcome.contract') }}</p>
              @if (ws.org()?.role === 'owner') { <div class="row"><a st-button variant="primary" routerLink="/organization" [queryParams]="{ tab: 'privacy' }">{{ t('welcome.contract.read') }}</a></div> }
              @else { <p class="muted" role="status">{{ t('welcome.contract.askOwner') }}</p> }
            </div>
          }
          @else if (canCreate()) { <ng-container [ngTemplateOutlet]="form" /> }
          @else { <p class="muted" role="status">{{ t('welcome.askAdmin') }}</p> }
          <p class="small muted">{{ t('welcome.help') }} <a routerLink="/help/prise-en-main">{{ t('welcome.guide') }}</a></p>
        </section>
      } @else {
        <div class="page-head">
          <h1>{{ t('nav.projects') }}</h1><st-help-link view="projects" />
          @if (canCreate()) { <button st-button variant="primary" type="button" (click)="creating.set(true)">{{ t('projects.new') }}</button> }
        </div>
        <st-table [columns]="columns()" [rows]="rows()" [loading]="ws.loading()" [clickable]="true" [stack]="true" [caption]="t('nav.projects')" [emptyTitle]="t('projects.empty')" (rowClick)="openRow($event)" />
      }
    </div>

    <st-sheet [(open)]="creating" [title]="t('projects.new')"><ng-container [ngTemplateOutlet]="form" /></st-sheet>
  `,
  styles: `
    .welcome { max-width: 40rem; justify-self: center; width: 100%; padding: var(--sp-6); gap: var(--sp-4); }
    .steps { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-4); color: var(--text-2); font-size: var(--fs-13); }
    .steps li { display: flex; align-items: center; gap: var(--sp-2); }
    .n { display: inline-grid; place-items: center; width: 1.5rem; height: 1.5rem; border-radius: 50%; border: 1px solid var(--border-strong); font-variant-numeric: tabular-nums; }
    .now { color: var(--text); font-weight: 560; } .now .n { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
    @media (max-width: 480px) { .welcome { padding: var(--sp-4); } }
  `,
})
export class ProjectsPage {
  protected readonly ws = inject(Workspace);
  protected readonly contract = inject(ContractStatusStore);
  private readonly auth = inject(Auth);
  private readonly api = inject(ProjectsApi);
  private readonly analytics = inject(AnalyticsApi);
  private readonly settings = inject(SettingsApi);
  private readonly filters = inject(GlobalFilters);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly creating = signal(false);
  /** `?new=1` (the "+ New project" entry of the toolbar project menu) opens the creation sheet. */
  private readonly askNew = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.has('new'))), { initialValue: false });
  protected readonly name = signal('');
  protected readonly site = signal('');
  protected readonly devSite = signal('');
  // Errors only once something is typed: both fields are optional, the origins can be added later in Settings.
  protected readonly siteError = computed(() => (this.site().trim() && !siteOrigin(this.site()) ? this.t('projects.siteInvalid') : ''));
  protected readonly devError = computed(() => (this.devSite().trim() && !siteOrigin(this.devSite()) ? this.t('projects.siteInvalid') : ''));
  /** Creating a project needs admin (server: MinRole admin). */
  protected readonly canCreate = computed(() => !!this.ws.org() && ['owner', 'admin'].includes(this.ws.org()?.role ?? ''));
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly rows = computed(() => this.ws.projects().filter((p) => p.organizationId === this.filters.value().org));
  protected readonly columns = computed<Column<Project>[]>(() => [
    { key: 'name', label: this.t('projects.name') },
    { key: 'publicKey', label: this.t('projects.key') },
    { key: 'allowedOrigins', label: this.t('projects.origins'), value: (p) => p.allowedOrigins.join(', ') || '—' },
    { key: 'createdAt', label: this.t('projects.created'), value: (p) => (p.createdAt ? this.i18n.date(p.createdAt) : '') },
  ]);

  constructor() {
    effect(() => {
      if (!this.askNew() || this.ws.loading()) return;
      untracked(() => {
        if (this.rows().length && this.canCreate()) this.creating.set(true); // no project yet: the Welcome form is already on screen
        void this.router.navigate([], { queryParams: { new: null }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });
  }

  /** Opens the install page (snippet + live verification) of that project. */
  protected async open(p: Project, path = '/settings/install'): Promise<void> {
    await this.router.navigate([path], { queryParams: { org: p.organizationId, project: p.id, cohort: null, notCohort: null }, queryParamsHandling: 'merge' });
  }

  /** A row opens the project itself; one that never received an event opens its install page instead. */
  protected async openRow(p: Project): Promise<void> {
    const live = await firstValueFrom(this.settings.events(p.id)).then(hasEvents, () => true); // unknown: the Overview explains an empty project anyway
    await this.open(p, live ? '/overview' : '/settings/install');
  }

  protected async create(e: Event): Promise<void> {
    e.preventDefault();
    const org = this.ws.org();
    if (!org || this.busy()) return;
    // The server creates the project in the session org: never in another org than the one shown.
    if (this.auth.sessionOrg() !== org.id) { this.error.set(this.t('projects.orgPending')); return; }
    if (nameProblem(this.t, this.name())) { this.error.set(nameProblem(this.t, this.name())); return; }
    if (this.siteError() || this.devError()) return;
    const allowedOrigins = [...new Set([siteOrigin(this.site()), siteOrigin(this.devSite())].filter((o): o is string => !!o))];
    this.error.set(''); this.busy.set(true);
    try {
      const p = await firstValueFrom(this.api.create({ name: this.name().trim(), allowedOrigins }));
      // From here the project exists: nothing below may report a failure or leave the form filled in (a second submit would create a duplicate).
      this.creating.set(false); this.name.set(''); this.site.set(''); this.devSite.set('');
      // Starter dashboard: a bonus, never a reason to fail the creation.
      await firstValueFrom(this.analytics.createDashboard(p.id, starterDashboard(this.t))).catch(() => undefined);
      // refresh() swallows its own errors: the only way to know it worked is to find the new project in the list. Without it, opening the
      // project would send `project=<id>` of something the selection does not know, and the page would fall back on ANOTHER project's install page.
      await this.ws.refresh({ silent: true });
      if (!this.ws.projects().some((x) => x.id === p.id)) { this.toasts.show(this.t('projects.created.stale'), 'error'); return; }
      this.toasts.show(this.t('projects.created.toast'), 'success');
      await this.open(p).catch(() => undefined); // UC1: straight to the snippet
    } catch (err) {
      const key = createErrorKey(err);
      this.error.set(this.t(key));
      if (key === 'projects.contractFirst') void this.contract.load(); // a version was published meanwhile: show the way to it
    } finally { this.busy.set(false); }
  }
}
