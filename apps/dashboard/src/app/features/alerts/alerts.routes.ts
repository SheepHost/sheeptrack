import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./alerts.page').then((m) => m.AlertsPage) }] satisfies Routes;
