import { inject, isDevMode } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { authGuard, operatorGuard } from './core/auth';

/**
 * Root router - frozen. Each feature owns `features/<name>/<name>.routes.ts` (default export: Routes) and may add child
 * routes there freely. Public screens sit outside the shell; everything else renders inside it behind `authGuard`.
 * `data.filters` marks analysis views: the toolbar shows period, environment and version only there ('env': the environment only). `data.cohort`: see CohortView.
 */
const F = { filters: true };
/** Kept as counts per page or per error, not per person: the cohort of the toolbar cannot apply. */
const G = { ...F, cohort: 'ignored' };
export const routes: Routes = [
  { path: 'login', title: 'auth.login.title', loadChildren: () => import('./features/login/login.routes') },
  // "Create an account" buttons of the public site: the login page, opened on its account form.
  { path: 'signup', redirectTo: ({ queryParams }) => inject(Router).createUrlTree(['/login'], { queryParams: { ...queryParams, create: 1 } }) },
  // Link of the confirmation e-mail, public whether or not a session exists.
  { path: 'verify-email', redirectTo: ({ queryParams }) => inject(Router).createUrlTree(['/login/verify-email'], { queryParams }) },
  { path: 'unavailable', title: 'unavailable.title', loadChildren: () => import('./features/unavailable/unavailable.routes') },
  { path: '2fa', title: 'auth.2fa.title', loadChildren: () => import('./features/two-factor/two-factor.routes') },
  { path: 'invitation/:token', title: 'invitation.title', loadChildren: () => import('./features/invitation/invitation.routes') },
  // Link written by the server in invitation e-mails (`/invitations/accept?token=`), public whether or not a session exists.
  { path: 'invitations/accept', redirectTo: ({ queryParams }) => `/invitation/${encodeURIComponent(queryParams['token'] ?? '')}` },
  { path: 'share/:token', title: 'title.share', loadChildren: () => import('./features/share/share.routes') },
  // Contract of the hosted offer: two public texts, and the signed copies (which ask for a session themselves).
  { path: 'legal', loadChildren: () => import('./features/legal/legal.routes') },
  // Component gallery: only served by the dev server. In a production build the path falls through to the not-found page.
  ...(isDevMode() ? [{ path: 'dev/kit', title: 'title.devKit', canActivate: [authGuard], loadChildren: () => import('./features/dev-kit/dev-kit.routes') }] : []),
  {
    path: '',
    loadComponent: () => import('./shell/shell').then((m) => m.Shell),
    canActivate: [authGuard],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'overview' },
      { path: 'trends', title: 'nav.trends', data: F, loadChildren: () => import('./features/insights/insights.routes') },
      { path: 'overview', title: 'nav.overview', data: F, loadChildren: () => import('./features/overview/overview.routes') },
      { path: 'sessions', title: 'nav.sessions', data: F, loadChildren: () => import('./features/sessions/sessions.routes') },
      { path: 'events', title: 'nav.events', data: F, loadChildren: () => import('./features/events/events.routes') },
      { path: 'funnels', title: 'nav.funnels', data: F, loadChildren: () => import('./features/funnels/funnels.routes') },
      { path: 'retention', title: 'nav.retention', data: F, loadChildren: () => import('./features/retention/retention.routes') },
      { path: 'paths', title: 'nav.paths', data: F, loadChildren: () => import('./features/paths/paths.routes') },
      { path: 'cohorts', title: 'nav.cohorts', loadChildren: () => import('./features/cohorts/cohorts.routes') },
      { path: 'heatmaps', title: 'nav.heatmaps', data: G, loadChildren: () => import('./features/heatmaps/heatmaps.routes') },
      { path: 'flags', title: 'nav.flags', loadChildren: () => import('./features/flags/flags.routes') },
      { path: 'experiments', title: 'nav.experiments', loadChildren: () => import('./features/experiments/experiments.routes') },
      // Consent now lives in Settings; old links (install flow, guides, bookmarks) keep working.
      { path: 'consent', redirectTo: ({ queryParams }) => inject(Router).createUrlTree(['/settings/consent'], { queryParams }) },
      { path: 'errors', title: 'nav.errors', data: G, loadChildren: () => import('./features/errors/errors.routes') },
      { path: 'dashboards', title: 'nav.dashboards', data: F, loadChildren: () => import('./features/dashboards/dashboards.routes') },
      { path: 'alerts', title: 'nav.alerts', loadChildren: () => import('./features/alerts/alerts.routes') },
      { path: 'settings', title: 'nav.settings', loadChildren: () => import('./features/settings/settings.routes') },
      { path: 'organization', title: 'nav.organization', loadChildren: () => import('./features/organization/organization.routes') },
      { path: 'account', title: 'account.title', loadComponent: () => import('./features/settings/settings-account.page').then((m) => m.SettingsAccountPage) },
      { path: 'help', title: 'nav.help', loadChildren: () => import('./features/help/help.routes') },
      { path: 'projects', title: 'nav.projects', loadChildren: () => import('./features/projects/projects.routes') },
      // Instance operator only (canMatch: for anyone else this path falls through to the 404 page below, and the section is never loaded).
      { path: 'admin', title: 'nav.admin', canMatch: [operatorGuard], loadChildren: () => import('./features/admin/admin.routes') },
      { path: '**', title: 'notfound.title', loadComponent: () => import('./shell/not-found').then((m) => m.NotFound) },
    ],
  },
];
