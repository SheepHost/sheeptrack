import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./login.page').then((m) => m.LoginPage) },
  { path: 'verify-email', title: 'verify.title', loadComponent: () => import('./verify-email.page').then((m) => m.VerifyEmailPage) },
  { path: 'forgot-password', title: 'reset.request.title', loadComponent: () => import('./forgot-password.page').then((m) => m.ForgotPasswordPage) },
  { path: 'reset-password', title: 'reset.title', loadComponent: () => import('./reset-password.page').then((m) => m.ResetPasswordPage) },
  { path: 'totp', title: 'auth.2fa.title', loadComponent: () => import('./totp-step.page').then((m) => m.TotpStepPage) },
] satisfies Routes;
