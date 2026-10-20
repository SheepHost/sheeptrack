import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./experiments.page').then((m) => m.ExperimentsPage) }] satisfies Routes;
