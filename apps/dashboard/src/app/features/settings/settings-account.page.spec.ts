import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { SettingsAccountPage } from './settings-account.page';

describe('SettingsAccountPage', () => {
  async function setup(oidcEnabled = false, config: object = {}) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const http = TestBed.inject(HttpTestingController), auth = TestBed.inject(Auth);
    auth.user.set({ id: 'u', email: 'a@b.c', totpEnabled: true });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(SettingsAccountPage), c = f.componentInstance as any;
    f.detectChanges();
    http.expectOne('/api/v1/auth/config').flush({ signupAllowed: false, oidcEnabled, tenancyMode: 'single', ...config });
    await f.whenStable();
    f.detectChanges();
    return { f, c, http, auth };
  }

  it('changes the password: checked before sending, then the form closes', async () => {
    const { f, c, http } = await setup();
    const t = (k: string) => TestBed.inject(I18n).t(k);
    c.openPassword();
    await c.changePassword(new Event('submit'));
    expect(c.passwordErrors()).toEqual({ current: t('auth.required'), next: t('auth.passwordHint') });
    c.currentPassword.set('old password 1'); c.newPassword.set('old password 1'); c.confirmPassword.set('other');
    await c.changePassword(new Event('submit'));
    expect(c.passwordErrors()).toEqual({ next: t('account.password.same'), confirm: t('reset.mismatch') });
    c.newPassword.set('new password 2'); c.confirmPassword.set('new password 2');
    const send = async (status: number, body: object | null = {}) => {
      const p = c.changePassword(new Event('submit')), req = http.expectOne('/api/v1/auth/change-password');
      req.flush(body, { status, statusText: 'x' }); await p; f.detectChanges();
      return req.request.body;
    };
    await send(401); expect(c.passwordErrors()).toEqual({ current: t('account.password.wrong') });
    await send(429); expect(c.passwordErrors()).toEqual({ form: t('auth.tooMany') });
    await send(403, { ssoRequired: true }); expect(c.passwordErrors()).toEqual({ form: t('account.password.sso') });
    expect(await send(204, null)).toEqual({ currentPassword: 'old password 1', password: 'new password 2' });
    expect(c.changing()).toBe(false); expect(c.newPassword()).toBe('');
  });

  it('an account without a password explains how to create one instead of a form', async () => {
    const { f, auth } = await setup();
    auth.user.set({ id: 'u', email: 'a@b.c', totpEnabled: false, hasPassword: false }); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid=no-password]')).not.toBeNull();
    expect(f.nativeElement.textContent).not.toContain(TestBed.inject(I18n).t('account.password.change'));
  });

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

  it('disables TOTP with a backup code typed with spaces and capitals', async () => {
    const { c, http } = await setup();
    c.code.set('ABCDE FGHJK');
    const p = c.disable(new Event('submit'));
    const req = http.expectOne('/api/v1/auth/totp/disable');
    expect(req.request.body).toEqual({ code: 'ABCDEFGHJK' });
    req.flush({ totpEnabled: false });
    await p;
  });

  it('shows the backup codes returned by enabling, once, and keeps them out of the page after "saved"', async () => {
    const { f, c, http, auth } = await setup();
    auth.user.set({ id: 'u', email: 'a@b.c', totpEnabled: false });
    c.code.set('123456');
    const p = c.verify(new Event('submit'));
    http.expectOne('/api/v1/auth/totp/verify').flush({ totpEnabled: true, backupCodes: ['abcde-fghjk', 'mnpqr-stuvw'] });
    await p;
    f.detectChanges();
    expect(auth.user()?.backupCodesRemaining).toBe(2);
    expect(f.nativeElement.textContent).toContain('abcde-fghjk');
    c.backupCodes.set(null);
    f.detectChanges();
    expect(f.nativeElement.textContent).not.toContain('abcde-fghjk');
    expect(f.nativeElement.textContent).toContain('2');
  });

  it('regenerates the backup codes with an app code only', async () => {
    const { c, http, auth } = await setup();
    c.regenCode.set('abcde-fghjk');
    await c.regenerate(new Event('submit'));
    http.expectNone('/api/v1/auth/totp/backup-codes');
    expect(c.regenError()).not.toBe('');
    c.regenCode.set('123 456');
    const p = c.regenerate(new Event('submit'));
    const req = http.expectOne('/api/v1/auth/totp/backup-codes');
    expect(req.request.body).toEqual({ code: '123456' });
    req.flush({ backupCodes: Array.from({ length: 10 }, (_, i) => 'aaaaa-bbbb' + i) });
    await p;
    expect(auth.user()?.backupCodesRemaining).toBe(10);
    expect(c.backupCodes()?.length).toBe(10);
  });

  it('keeps the old codes on screen state untouched when the app code is refused', async () => {
    const { c, http, auth } = await setup();
    auth.user.set({ id: 'u', email: 'a@b.c', totpEnabled: true, backupCodesRemaining: 4 });
    c.regenCode.set('123456');
    const p = c.regenerate(new Event('submit'));
    http.expectOne('/api/v1/auth/totp/backup-codes').flush({}, { status: 401, statusText: 'Unauthorized' });
    await p;
    expect(auth.user()?.backupCodesRemaining).toBe(4);
    expect(c.backupCodes()).toBeNull();
    expect(c.regenError()).not.toBe('');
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

  describe('account deletion', () => {
    it('asks for the password and the TOTP code, sends them and signs out', async () => {
      const { c, http, auth } = await setup();
      c.openDelete();
      c.password.set('hunter2 hunter2'); c.deleteCode.set('123 456');
      const p = c.deleteAccount(new Event('submit'));
      const req = http.expectOne('/api/v1/auth/delete-account');
      expect(req.request.body).toEqual({ password: 'hunter2 hunter2', code: '123456' });
      req.flush(null, { status: 204, statusText: 'No Content' });
      await p;
      expect(auth.user()).toBeNull();
    });

    it('asks for the e-mail instead of a password on an SSO-only account, and sends no code without TOTP', async () => {
      const { c, http, auth } = await setup();
      auth.user.set({ id: 'u', email: 'a@b.c', totpEnabled: false, hasPassword: false });
      c.openDelete();
      c.confirmEmail.set(' a@b.c ');
      const p = c.deleteAccount(new Event('submit'));
      const req = http.expectOne('/api/v1/auth/delete-account');
      expect(req.request.body).toEqual({ email: 'a@b.c' });
      req.flush(null, { status: 204, statusText: 'No Content' });
      await p;
    });

    it('does not call the server with an empty password or a malformed code', async () => {
      const { c, http } = await setup();
      c.openDelete();
      await c.deleteAccount(new Event('submit'));
      c.password.set('x'); c.deleteCode.set('12');
      await c.deleteAccount(new Event('submit'));
      http.expectNone('/api/v1/auth/delete-account');
      expect(c.deleteError()).not.toBe('');
    });

    it('keeps the account and shows a readable message when the credentials are refused', async () => {
      const { c, http, auth } = await setup();
      c.openDelete(); c.password.set('nope'); c.deleteCode.set('123456');
      const p = c.deleteAccount(new Event('submit'));
      http.expectOne('/api/v1/auth/delete-account').flush({}, { status: 401, statusText: 'Unauthorized' });
      await p;
      expect(auth.user()).not.toBeNull();
      expect(c.deleteError()).toBe('The password, e-mail address or code is wrong.');
    });

    it('lists the organizations that block the deletion and offers to delete the ones the user is alone in', async () => {
      const { c, f, http } = await setup();
      c.openDelete(); c.password.set('pw'); c.deleteCode.set('123456');
      const p = c.deleteAccount(new Event('submit'));
      http.expectOne('/api/v1/auth/delete-account').flush({ code: 'last_owner', organizations: [
        { id: '1', name: 'Team', soleMember: false }, { id: '2', name: 'Mine', soleMember: true }, { id: '3', name: 'Paid', soleMember: true, subscriptionActive: true } ] }, { status: 409, statusText: 'Conflict' });
      await p; f.detectChanges();
      const text = f.nativeElement.textContent as string;
      expect(text).toContain('only owner of: Team');
      expect(text).toContain('Also delete my organization(s) Mine');
      expect(text).toContain('Paid still has an active subscription');
      c.deleteOwned.set(true);
      const again = c.deleteAccount(new Event('submit'));
      const req = http.expectOne('/api/v1/auth/delete-account');
      expect(req.request.body).toMatchObject({ deleteOwnedOrganizations: true });
      req.flush({ code: 'last_owner', organizations: [] }, { status: 409, statusText: 'Conflict' });
      await again;
      expect(c.deleteOwned()).toBe(false);
    });

    it('ignores a second submit while one is running', async () => {
      const { c, http } = await setup();
      c.openDelete(); c.password.set('pw'); c.deleteCode.set('123456');
      const p = c.deleteAccount(new Event('submit'));
      await c.deleteAccount(new Event('submit'));
      http.expectOne('/api/v1/auth/delete-account').flush(null, { status: 204, statusText: 'No Content' });
      await p;
    });
  });

  it('Google as the instance provider: the block and its button follow what is linked', async () => {
    const { f, c, auth } = await setup(true, { oidcProvider: 'google' });
    const t = (k: string) => TestBed.inject(I18n).t(k), base = { id: 'u', email: 'a@b.c' };
    const text = (user: object) => { auth.user.set({ ...base, ...user }); f.detectChanges(); return f.nativeElement.textContent as string; };
    let s = text({});
    expect(s).toContain(t('account.googleHint')); expect(s).toContain(t('account.googleLink')); expect(s).not.toContain('SSO');
    s = text({ oidcLinked: true, oidcProvider: 'google', hasPassword: false });
    expect(s).toContain(t('account.googleLinkedHint')); expect(s).toContain(t('account.googleRelink')); expect(s).toContain(t('account.password.noneGoogle'));
    s = text({ oidcLinked: true, oidcProvider: null, hasPassword: false }); // linked to the organization's SSO
    expect(s).toContain(t('account.oidcLinkedHint')); expect(s).toContain(t('account.googleReplace')); expect(s).toContain(t('account.password.none'));
    f.componentRef.setInput('sso', 'linked'); f.componentRef.setInput('provider', 'google'); f.detectChanges();
    expect(f.nativeElement.textContent).toContain(t('account.googleDone'));
    f.componentRef.setInput('sso', 'already_linked'); f.detectChanges();
    expect(c.linkError()).toBe('auth.google.already_linked');
  });

  it('offers the explicit SSO link only when OIDC is enabled', async () => {
    expect((await setup(false)).f.nativeElement.textContent).not.toContain('SSO');
    TestBed.resetTestingModule();
    expect((await setup(true)).f.nativeElement.textContent).toMatch(/SSO/);
  });
});
