import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./retention.page').then((m) => m.RetentionPage) }] satisfies Routes;
