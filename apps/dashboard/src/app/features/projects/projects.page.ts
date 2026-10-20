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
import { snippet } from './snippet';

@Component({
  selector: 'st-projects-page',
  imports: [Table, Button, Sheet, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head">
        <h1>{{ t('nav.projects') }}</h1>
        <button st-button variant="primary" type="button" [disabled]="!ws.org()" (click)="creating.set(true)">{{ t('projects.new') }}</button>
      </div>
      <st-table [columns]="columns()" [rows]="rows()" [loading]="ws.loading()" [clickable]="true" [caption]="t('nav.projects')" [emptyTitle]="t('projects.empty')" (rowClick)="selected.set($event)">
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

    <st-sheet [open]="!!selected()" (openChange)="$event || selected.set(null)" [title]="selected()?.name ?? ''">
      @if (selected(); as p) {
        <p class="small muted">{{ t('projects.snippetHint') }}</p>
        <pre class="code" tabindex="0">{{ code(p) }}</pre>
        <div class="row">
          <button st-button type="button" (click)="copy(p)">{{ t('projects.copy') }}</button>
        </div>
      }
    </st-sheet>
  `,
  styles: `.code { margin: 0; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); overflow-x: auto; white-space: pre; }`,
})
export class ProjectsPage {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(ProjectsApi);
  private readonly filters = inject(GlobalFilters);
  private readonly toasts = inject(Toasts);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly creating = signal(false);
  protected readonly selected = signal<Project | null>(null);
  protected readonly name = signal('');
  protected readonly origins = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly rows = computed(() => this.ws.projects().filter((p) => p.organization_id === this.filters.value().org));
  protected readonly columns = computed<Column<Project>[]>(() => [
    { key: 'name', label: this.t('projects.name') },
    { key: 'public_key', label: this.t('projects.key') },
    { key: 'allowed_origins', label: this.t('projects.origins'), value: (p) => p.allowed_origins.join(', ') },
    { key: 'created_at', label: this.t('projects.created'), value: (p) => (p.created_at ? this.i18n.date(p.created_at) : '') },
  ]);

  protected code(p: Project): string { return snippet(p.public_key, location.origin); }

  protected async copy(p: Project): Promise<void> {
    try { await navigator.clipboard.writeText(this.code(p)); this.toasts.show(this.t('projects.copied'), 'success'); } catch { this.toasts.show(this.t('projects.copyFailed'), 'error'); }
  }

  protected async create(e: Event): Promise<void> {
    e.preventDefault();
    const org = this.ws.org();
    if (!org || this.busy()) return;
    if (!this.name().trim()) { this.error.set(this.t('auth.required')); return; }
    this.error.set(''); this.busy.set(true);
    try {
      const p = await firstValueFrom(this.api.create({ organization_id: org.id, name: this.name().trim(), allowed_origins: this.origins().split(',').map((s) => s.trim()).filter(Boolean) }));
      await this.ws.refresh();
      this.creating.set(false); this.name.set(''); this.origins.set('');
      this.selected.set(p); // show the snippet right away
      this.toasts.show(this.t('projects.created.toast'), 'success');
    } catch { this.error.set(this.t('projects.failed')); } finally { this.busy.set(false); }
  }
}
