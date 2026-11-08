import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject, of } from 'rxjs';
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
