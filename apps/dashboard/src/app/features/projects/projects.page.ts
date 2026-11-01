import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ProjectsApi } from '../../core/api';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Project } from '../../core/models';
import { Workspace } from '../../core/workspace';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Sheet } from '../../ui/sheet';
import { Column, Table } from '../../ui/table';
import { Toasts } from '../../ui/toast';
import { Router } from '@angular/router';
import { HelpLink } from '../help/help-link';

@Component({
  selector: 'st-projects-page',
  imports: [HelpLink, Table, Button, Sheet, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head">
        <h1>{{ t('nav.projects') }}</h1><st-help-link view="projects" />
        <button st-button variant="primary" type="button" [disabled]="!ws.org()" (click)="creating.set(true)">{{ t('projects.new') }}</button>
      </div>
      <st-table [columns]="columns()" [rows]="rows()" [loading]="ws.loading()" [clickable]="true" [caption]="t('nav.projects')" [emptyTitle]="t('projects.empty')" (rowClick)="open($event)">
        <button empty-action st-button variant="primary" type="button" [disabled]="!ws.org()" (click)="creating.set(true)">{{ t('projects.new') }}</button>
      </st-table>
    </div>

    <st-sheet [(open)]="creating" [title]="t('projects.new')">
      <form class="stack" (submit)="create($event)" novalidate>
        <st-input [label]="t('projects.name')" [required]="true" [(value)]="name" [error]="error()" />
        <st-input [label]="t('projects.origins')" type="url" placeholder="https://example.com" [(value)]="origins" />
        <p class="muted small">{{ t('projects.originsHint') }}</p>
        <div class="row"><button st-button variant="primary" type="submit" [loading]="busy()">{{ t('projects.create') }}</button></div>
      </form>
    </st-sheet>
  `,
})
export class ProjectsPage {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(ProjectsApi);
  private readonly filters = inject(GlobalFilters);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly creating = signal(false);
  protected readonly name = signal('');
  protected readonly origins = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly rows = computed(() => this.ws.projects().filter((p) => p.organizationId === this.filters.value().org));
  protected readonly columns = computed<Column<Project>[]>(() => [
    { key: 'name', label: this.t('projects.name') },
    { key: 'publicKey', label: this.t('projects.key') },
    { key: 'allowedOrigins', label: this.t('projects.origins'), value: (p) => p.allowedOrigins.join(', ') },
    { key: 'createdAt', label: this.t('projects.created'), value: (p) => (p.createdAt ? this.i18n.date(p.createdAt) : '') },
  ]);

  /** Opens the install page (snippet + live verification) of that project. */
  protected async open(p: Project): Promise<void> {
    await this.router.navigate(['/settings/install'], { queryParams: { org: p.organizationId, project: p.id }, queryParamsHandling: 'merge' });
  }

  protected async create(e: Event): Promise<void> {
    e.preventDefault();
    const org = this.ws.org();
    if (!org || this.busy()) return;
    if (!this.name().trim()) { this.error.set(this.t('auth.required')); return; }
    this.error.set(''); this.busy.set(true);
    try {
      const p = await firstValueFrom(this.api.create({ name: this.name().trim(), allowedOrigins: this.origins().split(',').map((s) => s.trim()).filter(Boolean) }));
      await this.ws.refresh();
      this.creating.set(false); this.name.set(''); this.origins.set('');
      this.toasts.show(this.t('projects.created.toast'), 'success');
      await this.open(p); // UC1: straight to the snippet
    } catch { this.error.set(this.t('projects.failed')); } finally { this.busy.set(false); }
  }
}
