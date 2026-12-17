import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject, of } from 'rxjs';
import { AuthApi, OrganizationsApi, ProjectsApi } from './api';
import { Auth } from './auth';
import { GlobalFilters } from './filters';
import { Workspace } from './workspace';

const orgs = ['X', 'Y'].map((id) => ({ id, name: id, role: 'owner' }));
const me = { user: { id: 'u', email: 'a@b.c' }, organizations: [], currentOrganizationId: 'X', tenancyMode: 'multi' as const };

describe('Workspace remembered selection (readLast)', () => {
  afterEach(() => localStorage.removeItem('st.workspace'));
  const settle = async () => { for (let i = 0; i < 5; i++) { TestBed.tick(); await new Promise((r) => setTimeout(r)); } };

  async function run(stored: string | null) {
    if (stored === null) localStorage.removeItem('st.workspace'); else localStorage.setItem('st.workspace', stored);
    TestBed.configureTestingModule({ providers: [
      provideRouter([{ path: 'overview', children: [] }]),
      { provide: OrganizationsApi, useValue: { list: () => of(orgs) } },
      { provide: ProjectsApi, useValue: { list: () => of([]) } },
      { provide: AuthApi, useValue: { setLocale: () => of({}), switchOrg: () => new Subject() } },
    ] });
    await TestBed.inject(Router).navigateByUrl('/overview');
    TestBed.inject(Auth).setMe(me);
    TestBed.inject(Workspace);
    await settle();
    return TestBed.inject(GlobalFilters).value().org;
  }

  it('uses a valid remembered organization (control: the stored value is really read)', async () => expect(await run('{"org":"Y"}')).toBe('Y'));
  it.each(['null', '[]', '"x"', '42', 'true', '{bad', '{"org":5}'])('a stored %s falls back to the first organization without throwing', async (raw) => {
    expect(await run(raw)).toBe('X');
  });
  it('nothing stored falls back to the first organization', async () => expect(await run(null)).toBe('X'));
});
