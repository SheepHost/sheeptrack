import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { SettingsAccountPage } from './settings-account.page';

describe('SettingsAccountPage', () => {
  async function setup(oidcEnabled = false) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const http = TestBed.inject(HttpTestingController), auth = TestBed.inject(Auth);
    auth.user.set({ id: 'u', email: 'a@b.c', totpEnabled: true });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(SettingsAccountPage), c = f.componentInstance as any;
    f.detectChanges();
    http.expectOne('/api/v1/auth/config').flush({ signupAllowed: false, oidcEnabled, tenancyMode: 'single' });
    await f.whenStable();
    f.detectChanges();
    return { f, c, http, auth };
  }

  it('disables TOTP with a code and updates the local user', async () => {
    const { c, http, auth } = await setup();
    c.code.set('123 456');
    const p = c.disable(new Event('submit'));
    const req = http.expectOne('/api/v1/auth/totp/disable');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ code: '123456' });
    req.flush({ totpEnabled: false });
    await p;
    expect(auth.user()?.totpEnabled).toBe(false);
  });

  it('keeps TOTP on and shows the error when the code is refused', async () => {
    const { c, http, auth } = await setup();
    c.code.set('123456');
    const p = c.disable(new Event('submit'));
    http.expectOne('/api/v1/auth/totp/disable').flush({}, { status: 401, statusText: 'Unauthorized' });
    await p;
    expect(auth.user()?.totpEnabled).toBe(true);
    expect(c.error()).not.toBe('');
  });

  it('rejects a malformed code without calling the server', async () => {
    const { c, http } = await setup();
    c.code.set('12');
    await c.disable(new Event('submit'));
    http.expectNone('/api/v1/auth/totp/disable');
  });

  it('starts the explicit SSO link with POST /me/oidc/link and follows the returned URL', async () => {
    const { c, http } = await setup(true);
    const p = c.linkOidc();
    const req = http.expectOne('/api/v1/me/oidc/link');
    expect(req.request.method).toBe('POST');
    req.flush({ url: '#idp' });
    await p;
    expect(location.hash).toBe('#idp');
  });

  it('offers the explicit SSO link only when OIDC is enabled', async () => {
    expect((await setup(false)).f.nativeElement.textContent).not.toContain('SSO');
    TestBed.resetTestingModule();
    expect((await setup(true)).f.nativeElement.textContent).toMatch(/SSO/);
  });
});
