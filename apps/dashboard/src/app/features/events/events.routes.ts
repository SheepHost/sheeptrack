import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./events.page').then((m) => m.EventsPage) },
  { path: 'live', loadComponent: () => import('./events-live.page').then((m) => m.EventsLivePage) },
] satisfies Routes;
