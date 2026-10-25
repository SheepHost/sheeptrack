import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./cohorts.page').then((m) => m.CohortsPage) },
  { path: ':id', loadComponent: () => import('./cohort-detail.page').then((m) => m.CohortDetailPage) },
] satisfies Routes;
