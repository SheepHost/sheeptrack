import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./share.page').then((m) => m.SharePage) },
  { path: 's/:sessionId', loadComponent: () => import('./share.page').then((m) => m.SharePage) },
] satisfies Routes;
