import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { I18n } from '../../core/i18n';
import { ForgotPasswordPage } from './forgot-password.page';

async function setup(mailConfigured?: boolean) {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
  const http = TestBed.inject(HttpTestingController), f = TestBed.createComponent(ForgotPasswordPage), c = f.componentInstance as any;
  f.detectChanges();
  http.expectOne('/api/v1/auth/config').flush({ signupAllowed: true, oidcEnabled: false, tenancyMode: 'single', mailConfigured });
  await TestBed.inject(I18n).ready; f.detectChanges();
  return { f, c, http, el: f.nativeElement as HTMLElement };
}

describe('ForgotPasswordPage', () => {
  it('without a mail server: says no link can be sent, before any address is typed', async () => {
    const { el } = await setup(false);
    expect(el.querySelector('form')).toBeNull();
    expect(el.textContent).toContain(TestBed.inject(I18n).t('reset.request.noMail'));
  });

  it.each([true, undefined])('with one (or a server that does not say, %s): the form', async (m) => {
    expect((await setup(m)).el.querySelector('form')).not.toBeNull();
  });

  it('a mistyped address is not "required"', async () => {
    const { c, http } = await setup(true);
    c.mail.set('nope'); await c.submit(new Event('submit'));
    expect(c.error()).toBe(TestBed.inject(I18n).t('org.emailInvalid'));
    http.expectNone('/api/v1/auth/forgot-password');
  });
});
