import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Auth } from './auth';
import { AuthApi, OrganizationsApi, ProjectsApi } from './api';
import { GlobalFilters } from './filters';
import { Capability, Organization, Project, ROLE_RANK, Role, RoleRestriction, holds } from './models';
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
  /** Session organization the `projects` list was loaded for (the server lists the projects of the session's organization only). */
  private readonly projectsOrg = signal<string | null>(null);
  readonly loading = signal(false);
  /** The last load of organizations / projects failed: an empty list then means "unknown", never "no project". */
  readonly loadError = signal(false);
  /** The organization list was loaded at least once for this account: only then does an empty one mean "none". */
  private readonly orgsKnown = signal(false);
  /** The account belongs to no organization (left or removed from the last one): the shell shows the screen that creates one. */
  readonly noOrg = computed(() => this.orgsKnown() && !this.orgs().length);
  private seq = 0;
  private quietSeq = 0;
  /** Organization whose session switch failed (the header fell back to the session org); shown with a Retry. */
  readonly failed = signal<string | null>(null);
  private tried: string | null = null; // avoids retry loops when a switch fails
  /**
   * What a link named that this user cannot reach: an organization they are not in, or a project that is not in the organization shown.
   * The selection then falls back to what exists, and this says so (the shell shows it) instead of silently opening something else.
   */
  readonly linkMiss = signal<{ kind: 'org' | 'project'; org: string | null } | null>(null);
  readonly org = computed(() => this.orgs().find((o) => o.id === this.filters.value().org) ?? null);
  readonly project = computed(() => this.projects().find((p) => p.id === this.filters.value().project) ?? null);
  /** Effective role for the current project (what the server checks), else the organization role. */
  readonly role = computed<Role | undefined>(() => this.project()?.role ?? this.org()?.role);
  /** Member and above: create and edit (cohorts, dashboards, experiments, share links…). Server-enforced; this only hides actions. */
  readonly canWrite = computed(() => ROLE_RANK[this.role() ?? 'viewer'] >= ROLE_RANK.member);
  /** Admin and above: settings, consent, deletions, stopping experiments. */
  readonly isAdmin = computed(() => ROLE_RANK[this.role() ?? 'viewer'] >= ROLE_RANK.admin);
  /** Custom role that applies to the current project (else to the organization); null when none. */
  readonly restriction = computed<RoleRestriction | null>(() => {
    const p = this.project();
    return (p?.restriction !== undefined ? p.restriction : this.org()?.restriction) ?? null;
  });
  /** Whether the current role, narrowed by its custom role, may do this on the current project. Server-enforced; this only hides actions. */
  can(cap: Capability): boolean { return holds(this.role(), this.restriction(), cap); }
  /** Same, for organization screens (members, roles, SSO, audit): the organization role and its custom role, whatever project is open. */
  orgCan(cap: Capability): boolean { const o = this.org(); return holds(o?.role, o?.restriction, cap); }

  constructor() {
    // Signed out: forget the previous account's organizations so nothing is requested (or shown) on its behalf.
    effect(() => { if (this.auth.user()) untracked(() => void this.refresh()); else untracked(() => { this.seq++; this.orgsKnown.set(false); this.orgs.set([]); this.projects.set([]); this.projectsOrg.set(null); this.linkMiss.set(null); this.tried = null; this.loading.set(false); this.loadError.set(false); }); });
    // Persistent selection: when the URL carries no org/project, restore the last one (or the first available).
    effect(() => {
      const f = this.filters.value(); const orgs = this.orgs(); const projects = this.projects();
      // Never fight an in-flight navigation (e.g. "create project -> open its install page"): re-run once it settles.
      if (!orgs.length || this.router.currentNavigation()) return;
      const last = readLast();
      const session = this.auth.sessionOrg();
      // The projects loaded are those of one organization (`projectsOrg`): a project of that list names its organization, so a link that
      // carries only a project, or an organization that disagrees with it, opens the organization the project belongs to.
      const named = f.project ? projects.find((p) => p.id === f.project) : undefined;
      const ofProject = named && orgs.some((o) => o.id === named.organizationId) ? named.organizationId : undefined;
      const org = ofProject ?? orgs.find((o) => o.id === (f.org ?? last.org))?.id ?? orgs[0].id;
      if (!ofProject && f.org && org !== f.org) untracked(() => this.linkMiss.set({ kind: 'org', org }));
      if (org !== session) {
        // This organization's projects are not loaded yet: keep the project the link names, bind the session, and resolve it once they are.
        if (org !== f.org) untracked(() => void this.filters.set({ org, project: f.project }));
        else if (org !== this.tried) untracked(() => void this.switchSession(org));
        return;
      }
      if (this.projectsOrg() !== org) return; // the session is bound, the list of that organization is on its way
      const inOrg = projects.filter((p) => p.organizationId === org);
      const found = inOrg.find((p) => p.id === (f.project ?? last.project))?.id;
      if (f.project && !found) untracked(() => this.linkMiss.set({ kind: 'project', org }));
      const project = found ?? inOrg[0]?.id ?? null;
      if (org !== f.org || project !== f.project) untracked(() => void this.filters.set({ org, project }));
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
    const asked = this.auth.sessionOrg();
    try {
      // The two lists fail separately: a session still bound to an organization the user left has no projects to list (403), and the
      // organizations are what lets the selection effect bind it to another one.
      const [orgs, projects] = await Promise.all([firstValueFrom(this.orgApi.list()), firstValueFrom(this.projectApi.list()).catch(() => null)]);
      if (n !== this.seq) return;
      this.orgs.set(orgs); this.orgsKnown.set(true);
      if (projects) { this.projects.set(projects); this.projectsOrg.set(asked); }
      else if (orgs.some((o) => o.id === asked)) this.loadError.set(true);
      else { this.projects.set([]); this.projectsOrg.set(null); }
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

  /** The person chose an organization or a project themselves: a "link not found" notice no longer applies. */
  clearMiss(): void { this.linkMiss.set(null); }

  /** The user just deleted this project: it leaves the list and the selection together, so it is not asked for again nor reported as a broken link. */
  async dropProject(id: string): Promise<void> {
    const rest = this.projects().filter((p) => p.id !== id);
    const selected = this.filters.set({ project: rest.find((p) => p.organizationId === this.filters.value().org)?.id ?? null });
    this.projects.set(rest);
    await selected;
    await this.refresh({ silent: true });
  }

  /** The user just left this organization, and the server bound the session to `next` (null: none left). */
  async left(org: string, next: string | null): Promise<void> {
    this.orgs.update((l) => l.filter((o) => o.id !== org)); this.projects.set([]); this.projectsOrg.set(null);
    await this.filters.set({ org: next, project: null });
    await this.refresh();
  }

  selectOrg(org: string): void {
    this.linkMiss.set(null);
    const project = this.projects().find((p) => p.organizationId === org)?.id ?? null;
    void this.filters.set({ org, project });
  }
}
