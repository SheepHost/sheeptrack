import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./sessions.page').then((m) => m.SessionsPage) },
  { path: 'playlists', data: { cohort: 'off' }, loadComponent: () => import('./playlists.page').then((m) => m.PlaylistsPage) },
  { path: ':id', data: { cohort: 'off' }, loadComponent: () => import('./session-player.page').then((m) => m.SessionPlayerPage) },
] satisfies Routes;
