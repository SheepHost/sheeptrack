import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./unavailable.page').then((m) => m.UnavailablePage) },
] satisfies Routes;
