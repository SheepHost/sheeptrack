import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Auth } from './auth';
import { AuthApi, OrganizationsApi, ProjectsApi } from './api';
import { GlobalFilters } from './filters';
import { Organization, Project, ROLE_RANK, Role } from './models';
import { store } from './storage';

const LAST = 'st.workspace';

/** Organizations and projects of the signed-in user, plus the current selection (kept in the URL and remembered). */
@Injectable({ providedIn: 'root' })
export class Workspace {
  private readonly filters = inject(GlobalFilters);
  private readonly router = inject(Router);
  private readonly auth = inject(Auth);
  private readonly orgApi = inject(OrganizationsApi);
  private readonly projectApi = inject(ProjectsApi);
  private readonly authApi = inject(AuthApi);

  readonly orgs = signal<Organization[]>([]);
  readonly projects = signal<Project[]>([]);
  readonly loading = signal(false);
  private tried: string | null = null; // avoids retry loops when a switch fails
  readonly org = computed(() => this.orgs().find((o) => o.id === this.filters.value().org) ?? null);
  readonly project = computed(() => this.projects().find((p) => p.id === this.filters.value().project) ?? null);
  /** Effective role for the current project (what the server checks), else the organization role. */
  readonly role = computed<Role | undefined>(() => this.project()?.role ?? this.org()?.role);
  /** Member and above: create and edit (cohorts, dashboards, experiments, share links…). Server-enforced; this only hides actions. */
  readonly canWrite = computed(() => ROLE_RANK[this.role() ?? 'viewer'] >= ROLE_RANK.member);
  /** Admin and above: settings, consent, deletions, stopping experiments. */
  readonly isAdmin = computed(() => ROLE_RANK[this.role() ?? 'viewer'] >= ROLE_RANK.admin);

  constructor() {
    // Signed out: forget the previous account's organizations so nothing is requested (or shown) on its behalf.
    effect(() => { if (this.auth.user()) untracked(() => void this.refresh()); else untracked(() => { this.orgs.set([]); this.projects.set([]); this.tried = null; }); });
    // Persistent selection: when the URL carries no org/project, restore the last one (or the first available).
    effect(() => {
      const f = this.filters.value(); const orgs = this.orgs(); const projects = this.projects();
      // Never fight an in-flight navigation (e.g. "create project -> open its install page"): re-run once it settles.
      if (!orgs.length || this.router.currentNavigation()) return;
      const last = JSON.parse(store.get(LAST) ?? '{}') as { org?: string; project?: string };
      const org = orgs.find((o) => o.id === (f.org ?? last.org))?.id ?? orgs[0].id;
      const inOrg = projects.filter((p) => p.organizationId === org);
      const project = inOrg.find((p) => p.id === (f.project ?? last.project))?.id ?? inOrg[0]?.id ?? null;
      if (org !== f.org || project !== f.project) untracked(() => void this.filters.set({ org, project }));
      else if (org !== this.auth.sessionOrg() && org !== this.tried) untracked(() => void this.switchSession(org));
      else store.set(LAST, JSON.stringify({ org, project }));
    });
  }

  async refresh(): Promise<void> {
    this.loading.set(true);
    try {
      const [orgs, projects] = await Promise.all([firstValueFrom(this.orgApi.list()), firstValueFrom(this.projectApi.list())]);
      this.orgs.set(orgs); this.projects.set(projects);
    } catch { /* offline banner / empty state handle it */ } finally { this.loading.set(false); }
  }

  /** The server scopes every request to the session's organization: rebind it, then reload that organization's projects. */
  private async switchSession(org: string): Promise<void> {
    this.tried = org;
    try { this.auth.setMe(await firstValueFrom(this.authApi.switchOrg(org))); await this.refresh(); } catch { /* keep current session org */ }
  }

  selectOrg(org: string): void {
    const project = this.projects().find((p) => p.organizationId === org)?.id ?? null;
    void this.filters.set({ org, project });
  }
}
