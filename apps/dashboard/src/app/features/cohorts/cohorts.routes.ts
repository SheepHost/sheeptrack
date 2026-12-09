import { Routes } from '@angular/router';
import { unsavedGuard } from '../../core/unsaved';

export default [
  { path: '', loadComponent: () => import('./cohorts.page').then((m) => m.CohortsPage) },
  { path: ':id', canDeactivate: [unsavedGuard], loadComponent: () => import('./cohort-detail.page').then((m) => m.CohortDetailPage) },
] satisfies Routes;
