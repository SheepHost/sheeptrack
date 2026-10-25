import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./errors.page').then((m) => m.ErrorsPage) },
  { path: ':id', loadComponent: () => import('./error-detail.page').then((m) => m.ErrorDetailPage) },
] satisfies Routes;
