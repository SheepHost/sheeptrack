import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./events.page').then((m) => m.EventsPage) },
  // the live stream has no period and no version: only the environment applies
  { path: 'live', data: { filters: 'env' }, loadComponent: () => import('./events-live.page').then((m) => m.EventsLivePage) },
] satisfies Routes;
