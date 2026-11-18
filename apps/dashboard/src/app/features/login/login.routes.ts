import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./login.page').then((m) => m.LoginPage) },
  { path: 'verify-email', loadComponent: () => import('./verify-email.page').then((m) => m.VerifyEmailPage) },
  { path: 'forgot-password', loadComponent: () => import('./forgot-password.page').then((m) => m.ForgotPasswordPage) },
  { path: 'reset-password', loadComponent: () => import('./reset-password.page').then((m) => m.ResetPasswordPage) },
  { path: 'totp', loadComponent: () => import('./totp-step.page').then((m) => m.TotpStepPage) },
] satisfies Routes;
