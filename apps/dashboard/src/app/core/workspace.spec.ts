import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { AuthApi, OrganizationsApi, ProjectsApi } from './api';
import { Auth } from './auth';
import { GlobalFilters } from './filters';
import { Workspace } from './workspace';

const me = (org: string) => ({ user: { id: 'u', email: 'a@b.c' }, organizations: [], currentOrganizationId: org, tenancyMode: 'multi' as const });
const orgs = ['X', 'Y', 'Z'].map((id) => ({ id, name: id, role: 'owner' }));

describe('Workspace session switch', () => {
  let calls: { org: string; res: Subject<unknown> }[];
  const settle = async () => { for (let i = 0; i < 5; i++) { TestBed.tick(); await new Promise((r) => setTimeout(r)); } };

  beforeEach(async () => {
    calls = [];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'overview', children: [] }]),
        { provide: OrganizationsApi, useValue: { list: () => of(orgs) } },
        { provide: ProjectsApi, useValue: { list: () => of([]) } },
        { provide: AuthApi, useValue: { switchOrg: (org: string) => { const res = new Subject<unknown>(); calls.push({ org, res }); return res; } } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/overview?org=X');
    TestBed.inject(Auth).setMe(me('X'));
    TestBed.inject(Workspace);
    await settle();
  });

  it('falls back to the session org and offers a retry when the switch fails', async () => {
    const ws = TestBed.inject(Workspace), filters = TestBed.inject(GlobalFilters);
    ws.selectOrg('Y'); await settle();
    calls[0].res.error(new Error('500')); await settle();
    expect(filters.value().org).toBe('X');
    expect(ws.failed()).toBe('Y');
    ws.retry(); await settle();
    expect(calls.map((c) => c.org)).toEqual(['Y', 'Y']);
  });

  it('X→Y→Z: a late answer for Y does not leave the header on Z with session Y', async () => {
    const ws = TestBed.inject(Workspace), filters = TestBed.inject(GlobalFilters), auth = TestBed.inject(Auth);
    ws.selectOrg('Y'); await settle();
    ws.selectOrg('Z'); await settle();
    calls.find((c) => c.org === 'Z')!.res.next(me('Z')); await settle();
    calls.find((c) => c.org === 'Y')!.res.next(me('Y')); await settle(); // arrives last
    calls.at(-1)!.res.next(me('Z')); await settle();
    expect(filters.value().org).toBe('Z');
    expect(auth.sessionOrg()).toBe('Z');
  });
});

describe('Workspace loading', () => {
  const settle = async () => { for (let i = 0; i < 5; i++) { TestBed.tick(); await new Promise((r) => setTimeout(r)); } };
  const project = (id: string, organizationId: string) => ({ id, organizationId, name: id });

  it('selecting an organization picks the first project of that organization, not of another one', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'overview', children: [] }]),
        { provide: OrganizationsApi, useValue: { list: () => of(orgs) } },
        { provide: ProjectsApi, useValue: { list: () => of([project('x1', 'X'), project('y1', 'Y'), project('y2', 'Y')]) } },
        { provide: AuthApi, useValue: { switchOrg: (org: string) => of(me(org)) } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/overview?org=X');
    TestBed.inject(Auth).setMe(me('X'));
    const ws = TestBed.inject(Workspace), filters = TestBed.inject(GlobalFilters);
    await settle();
    expect(filters.value()).toMatchObject({ org: 'X', project: 'x1' });
    ws.selectOrg('Y'); await settle();
    expect(filters.value()).toMatchObject({ org: 'Y', project: 'y1' });
    ws.selectOrg('Z'); await settle(); // no project in Z
    expect(filters.value().org).toBe('Z');
    expect(filters.value().project).toBeNull();
  });

  it('a failed load is an error, not "no project"; a retry that succeeds clears it', async () => {
    let fail = true;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'overview', children: [] }]),
        { provide: OrganizationsApi, useValue: { list: () => (fail ? throwError(() => new Error('500')) : of(orgs)) } },
        { provide: ProjectsApi, useValue: { list: () => of([project('x1', 'X')]) } },
        { provide: AuthApi, useValue: { switchOrg: (org: string) => of(me(org)) } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/overview');
    TestBed.inject(Auth).setMe(me('X'));
    const ws = TestBed.inject(Workspace);
    await settle();
    expect(ws.loadError()).toBe(true);
    expect(ws.loading()).toBe(false);
    expect(ws.orgs()).toEqual([]);
    fail = false;
    await ws.refresh(); await settle();
    expect(ws.loadError()).toBe(false);
    expect(ws.projects().map((p) => p.id)).toEqual(['x1']);
  });

  it('the latest refresh wins: a slow older answer does not overwrite the newer list, nor a later failure be erased', async () => {
    const slow = new Subject<typeof orgs>();
    let n = 0;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'overview', children: [] }]),
        { provide: OrganizationsApi, useValue: { list: () => (++n === 1 ? slow : of([orgs[0]])) } },
        { provide: ProjectsApi, useValue: { list: () => of([]) } },
        { provide: AuthApi, useValue: { switchOrg: (org: string) => of(me(org)) } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/overview');
    TestBed.inject(Auth).setMe(me('X'));
    const ws = TestBed.inject(Workspace);
    await settle();                       // refresh #1 is waiting on `slow`
    await ws.refresh(); await settle();   // refresh #2 answers at once: one org
    expect(ws.orgs().map((o) => o.id)).toEqual(['X']);
    slow.next(orgs); slow.complete(); await settle(); // #1 answers last, with three
    expect(ws.orgs().map((o) => o.id)).toEqual(['X']);
    expect(ws.loading()).toBe(false);
  });

  describe('organizations the session no longer matches', () => {
    let list: typeof orgs, switched: string[], projectAnswer: () => unknown;
    /** `session` is the organization the server session is bound to; `url` what the address names. */
    async function start(session: string | null, url: string): Promise<Workspace> {
      switched = [];
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'overview', children: [] }]),
          { provide: OrganizationsApi, useValue: { list: () => of(list) } },
          { provide: ProjectsApi, useValue: { list: () => projectAnswer() } },
          { provide: AuthApi, useValue: { switchOrg: (org: string) => { switched.push(org); return of(me(org)); } } },
        ],
      });
      await TestBed.inject(Router).navigateByUrl(url);
      TestBed.inject(Auth).setMe({ ...me('X'), currentOrganizationId: session });
      const ws = TestBed.inject(Workspace);
      await settle();
      return ws;
    }
    const forbidden = () => throwError(() => new Error('403'));
    beforeEach(() => localStorage.removeItem('st.workspace'));

    it.each([['Z', '/overview?org=Z'], [null, '/overview']])('session on %s, missing from the list: binds the session to an organization that is in it', async (session, url) => {
      list = orgs.slice(0, 2);
      projectAnswer = () => (TestBed.inject(Auth).sessionOrg() === 'X' ? of([project('x1', 'X')]) : forbidden());
      const ws = await start(session, url);
      expect(switched).toEqual(['X']);
      expect(ws.org()?.id).toBe('X');
      expect(ws.project()?.id).toBe('x1');
      expect(ws.loadError()).toBe(false);
      expect(ws.noOrg()).toBe(false);
    });

    it('no organization at all is not an error: it says so once the list is known, and creating one recovers', async () => {
      list = []; projectAnswer = () => (TestBed.inject(Auth).sessionOrg() === 'X' ? of([]) : forbidden());
      const ws = await start(null, '/overview');
      expect({ none: ws.noOrg(), error: ws.loadError(), loading: ws.loading() }).toEqual({ none: true, error: false, loading: false });
      list = [orgs[0]];
      await ws.refresh(); ws.selectOrg('X'); await settle();
      expect(switched).toEqual(['X']);
      expect({ org: ws.org()?.id, none: ws.noOrg(), error: ws.loadError() }).toEqual({ org: 'X', none: false, error: false });
    });

    it('projects failing alone keep the organizations and offer a retry', async () => {
      list = orgs; projectAnswer = () => throwError(() => new Error('500'));
      const ws = await start('X', '/overview?org=X');
      expect(ws.loadError()).toBe(true);
      expect(ws.org()?.id).toBe('X');
      expect(switched).toEqual([]);
      projectAnswer = () => of([project('x1', 'X')]);
      await ws.refresh(); await settle();
      expect(ws.loadError()).toBe(false);
      expect(ws.project()?.id).toBe('x1');
    });

    it('deleting the open project selects another one, or none, and never reports a broken link', async () => {
      let left = [project('x1', 'X'), project('x2', 'X')];
      list = [orgs[0]]; projectAnswer = () => of(left);
      const ws = await start('X', '/overview?org=X&project=x1'), filters = TestBed.inject(GlobalFilters);
      const seen: (string | null)[] = [];
      left = [left[1]]; const p = ws.dropProject('x1'); seen.push(...ws.projects().map((x) => x.id)); await p; await settle();
      expect({ seen, now: filters.value().project, miss: ws.linkMiss() }).toEqual({ seen: ['x2'], now: 'x2', miss: null });
      left = []; await ws.dropProject('x2'); await settle();
      expect({ now: filters.value().project, miss: ws.linkMiss() }).toEqual({ now: null, miss: null });
    });

    it('leaving the last organization, or one of two, needs no reload and shows no "not found" notice', async () => {
      list = orgs.slice(0, 2); projectAnswer = () => of([]);
      const ws = await start('X', '/overview?org=X'), auth = TestBed.inject(Auth);
      list = [orgs[1]]; auth.setMe(me('Y'));
      await ws.left('X', 'Y'); await settle();
      expect({ org: ws.org()?.id, miss: ws.linkMiss() }).toEqual({ org: 'Y', miss: null });
      list = []; projectAnswer = forbidden; auth.setMe({ ...me('Y'), currentOrganizationId: null });
      await ws.left('Y', null); await settle();
      expect({ none: ws.noOrg(), miss: ws.linkMiss(), error: ws.loadError() }).toEqual({ none: true, miss: null, error: false });
    });
  });

  describe('silent refresh (after a write)', () => {
    let orgCalls: number, projectCalls: number, projects: ReturnType<typeof project>[], projectAnswer: () => unknown;
    beforeEach(async () => {
      orgCalls = 0; projectCalls = 0; projects = [project('x1', 'X')]; projectAnswer = () => of(projects);
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'overview', children: [] }]),
          { provide: OrganizationsApi, useValue: { list: () => { orgCalls++; return of(orgs); } } },
          { provide: ProjectsApi, useValue: { list: () => { projectCalls++; return projectAnswer(); } } },
          { provide: AuthApi, useValue: { switchOrg: (org: string) => of(me(org)) } },
        ],
      });
      await TestBed.inject(Router).navigateByUrl('/overview?org=X');
      TestBed.inject(Auth).setMe(me('X'));
      TestBed.inject(Workspace);
      await settle();
    });

    it('fetches the projects only and never shows the loading state', async () => {
      const ws = TestBed.inject(Workspace);
      const orgsBefore = orgCalls, projectsBefore = projectCalls;
      projects = [project('x1', 'X'), project('x2', 'X')];
      const p = ws.refresh({ silent: true });
      expect(ws.loading()).toBe(false);
      await p;
      expect(orgCalls).toBe(orgsBefore);
      expect(projectCalls).toBe(projectsBefore + 1);
      expect(ws.projects().map((x) => x.id)).toEqual(['x1', 'x2']);
      expect(ws.loading()).toBe(false);
    });

    it('a failure keeps the lists on screen and raises no load error', async () => {
      const ws = TestBed.inject(Workspace);
      projectAnswer = () => throwError(() => new Error('500'));
      await ws.refresh({ silent: true });
      expect(ws.projects().map((x) => x.id)).toEqual(['x1']);
      expect(ws.loadError()).toBe(false);
    });

    it('a full refresh started meanwhile wins over a late silent answer', async () => {
      const ws = TestBed.inject(Workspace);
      const late = new Subject<ReturnType<typeof project>[]>();
      projectAnswer = () => late;
      const quiet = ws.refresh({ silent: true });
      projectAnswer = () => of([project('x9', 'X')]);
      await ws.refresh(); await settle();
      late.next([project('stale', 'X')]); late.complete(); await quiet; await settle();
      expect(ws.projects().map((x) => x.id)).toEqual(['x9']);
      expect(ws.loading()).toBe(false);
    });

    it('is a full refresh when nothing is loaded yet', async () => {
      const ws = TestBed.inject(Workspace);
      ws.orgs.set([]);
      const before = orgCalls;
      await ws.refresh({ silent: true });
      expect(orgCalls).toBe(before + 1);
    });
  });
});

describe('Workspace deep links', () => {
  const settle = async () => { for (let i = 0; i < 8; i++) { TestBed.tick(); await new Promise((r) => setTimeout(r)); } };
  const project = (id: string, organizationId: string) => ({ id, organizationId, name: id });
  const all = [project('x1', 'X'), project('y1', 'Y'), project('y2', 'Y')];

  /** The server lists the projects of the session organization only, and the session starts on X. */
  async function open(url: string) {
    let session = 'X';
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'overview', children: [] }]),
        { provide: OrganizationsApi, useValue: { list: () => of(orgs) } },
        { provide: ProjectsApi, useValue: { list: () => of(all.filter((p) => p.organizationId === session)) } },
        { provide: AuthApi, useValue: { switchOrg: (org: string) => { session = org; return of(me(org)); } } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl(url);
    TestBed.inject(Auth).setMe(me('X'));
    const ws = TestBed.inject(Workspace), filters = TestBed.inject(GlobalFilters);
    await settle();
    return { ws, filters };
  }

  it('a link to a project of another organization opens that organization and keeps the project', async () => {
    const { ws, filters } = await open('/overview?org=Y&project=y2');
    expect(filters.value()).toMatchObject({ org: 'Y', project: 'y2' });
    expect(TestBed.inject(Auth).sessionOrg()).toBe('Y');
    expect(ws.linkMiss()).toBeNull();
  });

  it('a link with a project of the session organization and no org opens that project', async () => {
    const { ws, filters } = await open('/overview?project=x1');
    expect(filters.value()).toMatchObject({ org: 'X', project: 'x1' });
    expect(ws.linkMiss()).toBeNull();
  });

  it('a project that is not in the named organization falls back to its first project and says so', async () => {
    const { ws, filters } = await open('/overview?org=X&project=y1');
    // y1 is not in X's list: the answer is "not found" (the first project of X is shown), never a mix of org X and project y1.
    expect(filters.value()).toMatchObject({ org: 'X', project: 'x1' });
    expect(ws.linkMiss()).toEqual({ kind: 'project', org: 'X' });
    ws.clearMiss();
    expect(ws.linkMiss()).toBeNull();
  });

  it('after the switch, a project that does not exist in the named organization is a not-found, not a mixed state', async () => {
    const { ws, filters } = await open('/overview?org=Y&project=nope');
    expect(filters.value()).toMatchObject({ org: 'Y', project: 'y1' });
    expect(ws.linkMiss()).toEqual({ kind: 'project', org: 'Y' });
  });

  it('an organization the user is not in falls back to theirs and says so', async () => {
    const { ws, filters } = await open('/overview?org=ghost');
    expect(filters.value().org).toBe('X');
    expect(ws.linkMiss()).toMatchObject({ kind: 'org', org: 'X' });
  });

  it('choosing an organization yourself clears the notice', async () => {
    const { ws } = await open('/overview?org=ghost');
    ws.selectOrg('Y'); await settle();
    expect(ws.linkMiss()).toBeNull();
  });
});

describe('Workspace capabilities', () => {
  const settle = async () => { for (let i = 0; i < 5; i++) { TestBed.tick(); await new Promise((r) => setTimeout(r)); } };
  const noReplays = { id: 'r1', name: 'No replays', baseRole: 'member' as const, removed: ['view_replays' as const], inactive: false };

  async function setup(project: Record<string, unknown>) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'overview', children: [] }]),
        { provide: OrganizationsApi, useValue: { list: () => of([{ id: 'X', name: 'X', role: 'member', restriction: noReplays }]) } },
        { provide: ProjectsApi, useValue: { list: () => of([{ id: 'x1', organizationId: 'X', name: 'x1', ...project }]) } },
        { provide: AuthApi, useValue: { switchOrg: (org: string) => of(me(org)) } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/overview?org=X&project=x1');
    TestBed.inject(Auth).setMe(me('X'));
    const ws = TestBed.inject(Workspace);
    await settle();
    return ws;
  }

  it('the organization custom role applies when the project says nothing (older server)', async () => {
    const ws = await setup({ role: 'member' });
    expect(ws.can('view_replays')).toBe(false);
    expect(ws.can('manage_flags')).toBe(true);
    expect(ws.orgCan('view_replays')).toBe(false);
  });

  it('a project without custom role (null) is not restricted by the organization one', async () => {
    const ws = await setup({ role: 'admin', restriction: null });
    expect(ws.can('view_replays')).toBe(true);
    expect(ws.can('manage_project')).toBe(true);
    // organization screens still follow the organization role
    expect(ws.orgCan('view_replays')).toBe(false);
    expect(ws.orgCan('manage_project')).toBe(false);
  });

  it('a project custom role replaces the organization one', async () => {
    const ws = await setup({ role: 'viewer', restriction: { id: 'r2', name: 'Read', baseRole: 'viewer', removed: ['export_data'], inactive: false } });
    expect(ws.can('view_replays')).toBe(true);
    expect(ws.can('export_data')).toBe(false);
    expect(ws.can('manage_flags')).toBe(false);
  });
});
