import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./errors.page').then((m) => m.ErrorsPage) }] satisfies Routes;
