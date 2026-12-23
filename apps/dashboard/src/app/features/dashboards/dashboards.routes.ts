import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';

export default [
  { path: '', data: { cohort: 'off' }, loadComponent: () => import('./dashboards.page').then((m) => m.DashboardsPage) },
  { path: 'insights', redirectTo: ({ queryParams }) => inject(Router).createUrlTree(['/trends'], { queryParams }) }, // former home of Trends
  { path: ':id', loadComponent: () => import('./dashboard.page').then((m) => m.DashboardPage) },
] satisfies Routes;
