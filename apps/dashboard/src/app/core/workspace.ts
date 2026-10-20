import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Auth } from './auth';
import { OrganizationsApi, ProjectsApi } from './api';
import { GlobalFilters } from './filters';
import { Organization, Project } from './models';
import { store } from './storage';

const LAST = 'st.workspace';

/** Organizations and projects of the signed-in user, plus the current selection (kept in the URL and remembered). */
@Injectable({ providedIn: 'root' })
export class Workspace {
  private readonly filters = inject(GlobalFilters);
  private readonly auth = inject(Auth);
  private readonly orgApi = inject(OrganizationsApi);
  private readonly projectApi = inject(ProjectsApi);

  readonly orgs = signal<Organization[]>([]);
  readonly projects = signal<Project[]>([]);
  readonly loading = signal(false);
  readonly org = computed(() => this.orgs().find((o) => o.id === this.filters.value().org) ?? null);
  readonly project = computed(() => this.projects().find((p) => p.id === this.filters.value().project) ?? null);

  constructor() {
    effect(() => { if (this.auth.user()) untracked(() => void this.refresh()); });
    // Persistent selection: when the URL carries no org/project, restore the last one (or the first available).
    effect(() => {
      const f = this.filters.value(); const orgs = this.orgs(); const projects = this.projects();
      if (!orgs.length) return;
      const last = JSON.parse(store.get(LAST) ?? '{}') as { org?: string; project?: string };
      const org = orgs.find((o) => o.id === (f.org ?? last.org))?.id ?? orgs[0].id;
      const inOrg = projects.filter((p) => p.organization_id === org);
      const project = inOrg.find((p) => p.id === (f.project ?? last.project))?.id ?? inOrg[0]?.id ?? null;
      if (org !== f.org || project !== f.project) untracked(() => void this.filters.set({ org, project }));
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

  selectOrg(org: string): void {
    const project = this.projects().find((p) => p.organization_id === org)?.id ?? null;
    void this.filters.set({ org, project });
  }
}
