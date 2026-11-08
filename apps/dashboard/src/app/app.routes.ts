import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { authGuard } from './core/auth';

/**
 * Root router - frozen. Each feature owns `features/<name>/<name>.routes.ts` (default export: Routes) and may add child
 * routes there freely. Public screens sit outside the shell; everything else renders inside it behind `authGuard`.
 * `data.filters` marks analysis views: the toolbar shows period, environment and version only there.
 */
const F = { filters: true };
export const routes: Routes = [
  { path: 'login', loadChildren: () => import('./features/login/login.routes') },
  { path: '2fa', loadChildren: () => import('./features/two-factor/two-factor.routes') },
  { path: 'invitation/:token', loadChildren: () => import('./features/invitation/invitation.routes') },
  // Link written by the server in invitation e-mails (`/invitations/accept?token=`), public whether or not a session exists.
  { path: 'invitations/accept', redirectTo: ({ queryParams }) => `/invitation/${encodeURIComponent(queryParams['token'] ?? '')}` },
  { path: 'share/:token', loadChildren: () => import('./features/share/share.routes') },
  // Component gallery: not for the public, but kept in prod builds (no build config change needed).
  { path: 'dev/kit', canActivate: [authGuard], loadChildren: () => import('./features/dev-kit/dev-kit.routes') },
  {
    path: '',
    loadComponent: () => import('./shell/shell').then((m) => m.Shell),
    canActivate: [authGuard],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'overview' },
      { path: 'trends', data: F, loadChildren: () => import('./features/insights/insights.routes') },
      { path: 'overview', data: F, loadChildren: () => import('./features/overview/overview.routes') },
      { path: 'sessions', data: F, loadChildren: () => import('./features/sessions/sessions.routes') },
      { path: 'events', data: F, loadChildren: () => import('./features/events/events.routes') },
      { path: 'funnels', data: F, loadChildren: () => import('./features/funnels/funnels.routes') },
      { path: 'retention', data: F, loadChildren: () => import('./features/retention/retention.routes') },
      { path: 'paths', data: F, loadChildren: () => import('./features/paths/paths.routes') },
      { path: 'cohorts', loadChildren: () => import('./features/cohorts/cohorts.routes') },
      { path: 'heatmaps', data: F, loadChildren: () => import('./features/heatmaps/heatmaps.routes') },
      { path: 'flags', loadChildren: () => import('./features/flags/flags.routes') },
      { path: 'experiments', loadChildren: () => import('./features/experiments/experiments.routes') },
      // Consent now lives in Settings; old links (install flow, guides, bookmarks) keep working.
      { path: 'consent', redirectTo: ({ queryParams }) => inject(Router).createUrlTree(['/settings/consent'], { queryParams }) },
      { path: 'errors', data: F, loadChildren: () => import('./features/errors/errors.routes') },
      { path: 'dashboards', data: F, loadChildren: () => import('./features/dashboards/dashboards.routes') },
      { path: 'settings', loadChildren: () => import('./features/settings/settings.routes') },
      { path: 'organization', loadChildren: () => import('./features/organization/organization.routes') },
      { path: 'account', loadComponent: () => import('./features/settings/settings-account.page').then((m) => m.SettingsAccountPage) },
      { path: 'help', loadChildren: () => import('./features/help/help.routes') },
      { path: 'projects', loadChildren: () => import('./features/projects/projects.routes') },
      { path: '**', loadComponent: () => import('./shell/not-found').then((m) => m.NotFound) },
    ],
  },
];
