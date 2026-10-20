import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./dashboards.page').then((m) => m.DashboardsPage) }] satisfies Routes;
