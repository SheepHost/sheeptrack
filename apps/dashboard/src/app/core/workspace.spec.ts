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