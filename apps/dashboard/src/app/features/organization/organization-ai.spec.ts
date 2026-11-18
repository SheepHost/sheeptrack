import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AiSettings } from './organization.api';
import { OrganizationAi, aiKeyErrorKey } from './organization-ai';

describe('aiKeyErrorKey', () => {
  it('tells a refused key from a malformed one and from other failures', () => {
    expect(aiKeyErrorKey(new HttpErrorResponse({ status: 400, error: { reason: 'refused' } }))).toBe('org.ai.refused');
    expect(aiKeyErrorKey(new HttpErrorResponse({ status: 400, error: { reason: 'format' } }))).toBe('org.ai.format');
    expect(aiKeyErrorKey(new HttpErrorResponse({ status: 500 }))).toBe('org.ai.saveFailed');
  });
});

const settings = (over: Partial<AiSettings> = {}) => ({ source: null, keyHint: null, setAt: null, model: 'm', ...over }) as AiSettings;

describe('OrganizationAi', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(OrganizationAi);
    const http = TestBed.inject(HttpTestingController);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = f.componentInstance as any;
    const select = (id: string) => { f.componentRef.setInput('orgId', id); f.detectChanges(); };
    return { f, http, c, select };
  }

  it('ignores the settings of an organization no longer selected', async () => {
    const { f, http, c, select } = setup();
    select('a');
    const a = http.expectOne('/api/v1/organizations/a/ai');
    select('b');
    http.expectOne('/api/v1/organizations/b/ai').flush(settings({ model: 'B' }));
    a.flush(settings({ model: 'A' }));
    await f.whenStable();
    expect(c.state()?.model).toBe('B');
    expect(c.failed()).toBe(false);
  });

  it('drops the key draft and the remove confirmation on an organization switch', () => {
    const { http, c, select } = setup();
    select('a');
    http.expectOne('/api/v1/organizations/a/ai').flush(settings());
    c.key.set('sk-ant-for-a'); c.error.set('x'); c.removing.set(true);
    select('b');
    expect(c.key()).toBe('');
    expect(c.error()).toBe('');
    expect(c.removing()).toBe(false);
  });

  it('refuses a removal while a key replacement is pending', async () => {
    const { f, http, c, select } = setup();
    select('a');
    http.expectOne('/api/v1/organizations/a/ai').flush(settings({ source: 'organization', keyHint: '…1234', setAt: '2026-01-01T00:00:00Z' }));
    c.key.set('sk-ant-new');
    void c.save(new Event('submit'));
    void c.remove();
    http.expectOne({ method: 'PUT', url: '/api/v1/organizations/a/ai/key' }).flush(settings({ source: 'organization', keyHint: '…9999', setAt: '2026-01-02T00:00:00Z', checked: true }));
    http.expectNone({ method: 'DELETE', url: '/api/v1/organizations/a/ai/key' });
    await f.whenStable();
    expect(c.busy()).toBe(false);
  });
});
