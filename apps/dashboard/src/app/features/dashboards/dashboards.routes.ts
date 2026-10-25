import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./dashboards.page').then((m) => m.DashboardsPage) },
  { path: 'insights', loadChildren: () => import('../insights/insights.routes') },
  { path: ':id', loadComponent: () => import('./dashboard.page').then((m) => m.DashboardPage) },
] satisfies Routes;
