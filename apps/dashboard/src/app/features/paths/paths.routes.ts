import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./paths.page').then((m) => m.PathsPage) }] satisfies Routes;
