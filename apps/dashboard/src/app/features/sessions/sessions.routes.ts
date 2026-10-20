import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./sessions.page').then((m) => m.SessionsPage) },
  { path: ':id', loadComponent: () => import('./session-player.page').then((m) => m.SessionPlayerPage) },
] satisfies Routes;
