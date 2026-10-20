import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./overview.page').then((m) => m.OverviewPage) }] satisfies Routes;
