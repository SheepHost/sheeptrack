import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./insights.page').then((m) => m.InsightsPage) }] satisfies Routes;
