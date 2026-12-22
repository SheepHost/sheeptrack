import { Routes } from '@angular/router';
import { authGuard } from '../../core/auth';

/** Contract pages, outside the shell so that they print cleanly. The two texts are public (the marketing site links to them). */
export default [
  { path: '', pathMatch: 'full', redirectTo: 'dpa' },
  { path: 'dpa', title: 'legal.dpa', data: { doc: 'dpa' }, loadComponent: () => import('./legal.page').then((m) => m.LegalPage) },
  { path: 'subprocessors', title: 'legal.sub', data: { doc: 'subprocessors' }, loadComponent: () => import('./legal.page').then((m) => m.LegalPage) },
  // Link written by the server in the copy sent after an acceptance.
  { path: 'signed/:orgId/:acceptanceId', title: 'legal.signed', canActivate: [authGuard], loadComponent: () => import('./signed.page').then((m) => m.SignedPage) },
  { path: '**', redirectTo: 'dpa' },
] satisfies Routes;
