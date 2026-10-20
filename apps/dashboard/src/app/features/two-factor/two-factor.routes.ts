import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./two-factor.page').then((m) => m.TwoFactorPage) }] satisfies Routes;
