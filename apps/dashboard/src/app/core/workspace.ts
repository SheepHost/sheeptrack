import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Auth } from './auth';
import { AuthApi, OrganizationsApi, ProjectsApi } from './api';
import { GlobalFilters } from './filters';
import { Organization, Project, ROLE_RANK, Role } from './models';
import { store } from './storage';

const LAST = 'st.workspace';

/** Last remembered selection; a corrupted or foreign localStorage value must not break the selection effect. */
function readLast(): { org?: string; project?: string } {
  try {
    const v: unknown = JSON.parse(store.get(LAST) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as { org?: string; project?: string }) : {};
  } catch { return {}; }
}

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
  /** The last load of organizations / projects failed: an empty list then means "unknown", never "no project". */
  readonly loadError = signal(false);
  private seq = 0;
  private quietSeq = 0;
  /** Organization whose session switch failed (the header fell back to the session org); shown with a Retry. */
  readonly failed = signal<string | null>(null);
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
    effect(() => { if (this.auth.user()) untracked(() => void this.refresh()); else untracked(() => { this.seq++; this.orgs.set([]); this.projects.set([]); this.tried = null; this.loading.set(false); this.loadError.set(false); }); });
    // Persistent selection: when the URL carries no org/project, restore the last one (or the first available).
    effect(() => {
      const f = this.filters.value(); const orgs = this.orgs(); const projects = this.projects();
      // Never fight an in-flight navigation (e.g. "create project -> open its install page"): re-run once it settles.
      if (!orgs.length || this.router.currentNavigation()) return;
      const last = readLast();
      const org = orgs.find((o) => o.id === (f.org ?? last.org))?.id ?? orgs[0].id;
      const inOrg = projects.filter((p) => p.organizationId === org);
      const project = inOrg.find((p) => p.id === (f.project ?? last.project))?.id ?? inOrg[0]?.id ?? null;
      if (org !== f.org || project !== f.project) untracked(() => void this.filters.set({ org, project }));
      else if (org !== this.auth.sessionOrg() && org !== this.tried) untracked(() => void this.switchSession(org));
      else store.set(LAST, JSON.stringify({ org, project }));
    });
  }

  /**
   * Reloads the lists. After a write that only touches a project (settings, origins, a new project), pass `silent`: only the projects are
   * fetched and the screen keeps showing what it has (no loading state, no table flashing) until the new list lands. A full refresh that
   * starts meanwhile wins, and so does a newer silent one.
   */
  async refresh(opts: { silent?: boolean } = {}): Promise<void> {
    if (opts.silent && this.orgs().length) {
      const n = this.seq, m = ++this.quietSeq;
      try {
        const projects = await firstValueFrom(this.projectApi.list());
        if (n === this.seq && m === this.quietSeq) this.projects.set(projects);
      } catch { /* the lists on screen stay: the write itself succeeded */ }
      return;
    }
    const n = ++this.seq; // the latest call wins: a slow earlier answer must not overwrite a newer list (or a sign-out)
    this.loading.set(true); this.loadError.set(false);
    try {
      const [orgs, projects] = await Promise.all([firstValueFrom(this.orgApi.list()), firstValueFrom(this.projectApi.list())]);
      if (n !== this.seq) return;
      this.orgs.set(orgs); this.projects.set(projects);
    } catch { if (n === this.seq) this.loadError.set(true); } finally { if (n === this.seq) this.loading.set(false); }
  }

  /** The server scopes every request to the session's organization: rebind it, then reload that organization's projects. */
  private async switchSession(org: string): Promise<void> {
    this.tried = org; this.failed.set(null);
    try {
      this.auth.setMe(await firstValueFrom(this.authApi.switchOrg(org)));
      // Picked another org meanwhile (X→Y→Z): let the selection effect switch again.
      if (this.filters.value().org !== org) { this.tried = null; return; }
      await this.refresh();
    } catch {
      if (this.filters.value().org !== org) return;
      // Never show org Y while the server still scopes requests (e.g. project creation) to the session org.
      this.failed.set(org);
      const session = this.auth.sessionOrg();
      if (session) void this.filters.set({ org: session, project: null });
    }
  }

  retry(): void {
    const org = this.failed();
    this.failed.set(null); this.tried = null;
    if (org) this.selectOrg(org);
  }

  selectOrg(org: string): void {
    const project = this.projects().find((p) => p.organizationId === org)?.id ?? null;
    void this.filters.set({ org, project });
  }
}
