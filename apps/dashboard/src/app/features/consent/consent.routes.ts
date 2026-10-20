import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./consent.page').then((m) => m.ConsentPage) }] satisfies Routes;
