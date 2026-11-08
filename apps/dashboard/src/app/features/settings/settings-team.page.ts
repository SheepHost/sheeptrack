import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, Column, Table, Toasts } from '../../ui';
import { OrganizationApi, Member } from '../organization/organization.api';
import { ProjectMember, SettingsApi } from './settings.api';
import { SettingsNoProject } from './no-project';

type Row = Member & { override: ProjectMember['role'] | null };
const ROLES: ProjectMember['role'][] = ['admin', 'member', 'viewer'];

/** Per-project role overrides (FR-PRJ-07). Owners keep their organization role; "inherit" removes the override. */
@Component({
  selector: 'st-settings-team-page',
  imports: [SettingsNoProject, Badge, Button, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!ws.project() && !ws.loading()) {
        <st-settings-no-project />
      } @else {
        <section class="card stack">
        <header class="card-head"><div><h2>{{ t('settings.team') }}</h2><p class="muted small">{{ t('team.hint') }}</p></div></header>
        @if (error()) { <p class="err" role="alert">{{ error() }} <button st-button size="sm" type="button" (click)="load()">{{ t('offline.retry') }}</button></p> }
        <st-table [columns]="columns()" [rows]="rows()" [loading]="loading()" [caption]="t('settings.team')" [emptyTitle]="t('team.empty')">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('member') { <strong>{{ row.name || row.email }}</strong> @if (row.name) { <span class="muted small"> {{ row.email }}</span> } }
              @case ('role') { <st-badge>{{ t('role.' + row.role) }}</st-badge> }
              @case ('override') {
                @if (row.role === 'owner' || !canEdit()) { <span class="muted">{{ row.override ? t('role.' + row.override) : t('team.inherit') }}</span> }
                @else {
                  <select class="sel" [attr.aria-label]="t('team.override')" [value]="row.override ?? ''" (change)="change(row, $any($event.target).value)">
                    <option value="">{{ t('team.inherit') }}</option>
                    @for (r of roles; track r) { <option [value]="r" [selected]="row.override === r">{{ t('role.' + r) }}</option> }
                  </select>
                }
              }
            }
          </ng-template>
        </st-table>
        </section>
      }
    </div>
  `,
  styles: `
    .err { color: var(--danger-text); }
    .sel { min-height: var(--hit); padding: 0 var(--sp-2); background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-control); }
  `,
})
export class SettingsTeamPage {
  protected readonly ws = inject(Workspace);
  private readonly orgApi = inject(OrganizationApi);
  private readonly api = inject(SettingsApi);
  private readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
  protected readonly roles = ROLES;
  protected readonly rows = signal<Row[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly canEdit = this.ws.isAdmin;
  protected readonly columns = computed<Column<Row>[]>(() => [
    { key: 'member', label: this.t('team.member') }, { key: 'role', label: this.t('team.orgRole') }, { key: 'override', label: this.t('team.override') },
  ]);

  constructor() { effect(() => { if (this.ws.project() && this.ws.org()) untracked(() => void this.load()); }); }

  protected async load(): Promise<void> {
    const p = this.ws.project(), o = this.ws.org();
    if (!p || !o) return;
    this.loading.set(true); this.error.set('');
    const stale = () => this.ws.project()?.id !== p.id; // switched project meanwhile: its own load owns the table
    try {
      const [members, overrides] = await Promise.all([firstValueFrom(this.orgApi.members(o.id)), firstValueFrom(this.api.members(p.id))]);
      if (stale()) return;
      this.rows.set(members.map((m) => ({ ...m, override: overrides.find((x) => x.userId === m.userId)?.role ?? null })));
    } catch (e) { if (!stale()) { this.rows.set([]); this.error.set(this.t((e as { status?: number }).status === 403 ? 'keys.forbidden' : 'keys.loadFailed')); } }
    finally { if (!stale()) this.loading.set(false); }
  }

  protected async change(row: Row, value: string): Promise<void> {
    const p = this.ws.project();
    if (!p) return;
    const next = (value || null) as Row['override'], before = this.rows();
    this.rows.set(before.map((r) => (r.userId === row.userId ? { ...r, override: next } : r))); // optimistic
    try {
      await firstValueFrom(next ? this.api.setMember(p.id, row.userId, next) : this.api.removeMember(p.id, row.userId));
      this.toasts.show(this.t('settings.saved'), 'success');
    } catch { this.rows.set(before); this.toasts.show(this.t('settings.saveFailed'), 'error'); }
  }
}
