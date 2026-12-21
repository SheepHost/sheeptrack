import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';
import { Auth } from '../../core/auth';
import { safeRedirect } from '../../core/redirect';

/** The login form is for signed-out visitors: with a session, go where the link was heading. */
export const guestGuard: CanActivateFn = async (route) => {
  const auth = inject(Auth), router = inject(Router);
  return (await auth.ensure()) ? router.parseUrl(safeRedirect(route.queryParamMap.get('redirect'))) : true;
};

export default [
  { path: '', canActivate: [guestGuard], loadComponent: () => import('./login.page').then((m) => m.LoginPage) },
  { path: 'verify-email', title: 'verify.title', loadComponent: () => import('./verify-email.page').then((m) => m.VerifyEmailPage) },
  { path: 'forgot-password', title: 'reset.request.title', loadComponent: () => import('./forgot-password.page').then((m) => m.ForgotPasswordPage) },
  { path: 'reset-password', title: 'reset.title', loadComponent: () => import('./reset-password.page').then((m) => m.ResetPasswordPage) },
  { path: 'totp', title: 'auth.2fa.title', loadComponent: () => import('./totp-step.page').then((m) => m.TotpStepPage) },
] satisfies Routes;
