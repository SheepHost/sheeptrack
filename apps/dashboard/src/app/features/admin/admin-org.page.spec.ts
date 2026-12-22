import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { AdminApi } from './admin.api';
import { AdminOrgPage } from './admin-org.page';

describe('AdminOrgPage: actors of the organization journal', () => {
  it('shows a member by e-mail, and anyone else as stored', () => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: AdminApi, useValue: { plans: () => of([]) } }] });
    const page = TestBed.runInInjectionContext(() => new AdminOrgPage()) as unknown as { d: { set(v: unknown): void }; who(actor: string): string };
    page.d.set({ members: [{ userId: 'u1', email: 'owner@example.com' }] });
    expect(page.who('user:u1')).toBe('owner@example.com');
    expect(page.who('user:gone')).toBe('user:gone');
    expect(page.who('api_key:k1')).toBe('api_key:k1');
  });
});
