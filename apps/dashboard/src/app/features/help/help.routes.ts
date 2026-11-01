import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./help-index.page').then((m) => m.HelpIndexPage) },
  { path: ':slug', loadComponent: () => import('./guide.page').then((m) => m.GuidePage) },
] satisfies Routes;
