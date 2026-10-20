import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./cohorts.page').then((m) => m.CohortsPage) }] satisfies Routes;
