import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./login.page').then((m) => m.LoginPage) },
  { path: 'verify-email', loadComponent: () => import('./verify-email.page').then((m) => m.VerifyEmailPage) },
  { path: 'totp', loadComponent: () => import('./totp-step.page').then((m) => m.TotpStepPage) },
] satisfies Routes;
