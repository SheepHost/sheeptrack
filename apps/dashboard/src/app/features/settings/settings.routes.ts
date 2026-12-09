import { inject } from '@angular/core';
import { Params, Router, Routes } from '@angular/router';
import { unsavedGuard } from '../../core/unsaved';

/** Redirect that keeps the global filters (project, period…) of the old URL. */
const moved = (path: string) => ({ queryParams }: { queryParams: Params }) => inject(Router).createUrlTree([path], { queryParams });

export default [
  {
    path: '',
    loadComponent: () => import('./settings.page').then((m) => m.SettingsPage),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'project' },
      { path: 'project', canDeactivate: [unsavedGuard], loadComponent: () => import('./settings-project.page').then((m) => m.SettingsProjectPage) },
      { path: 'install', loadComponent: () => import('./settings-install.page').then((m) => m.SettingsInstallPage) },
      { path: 'keys', loadComponent: () => import('./settings-keys.page').then((m) => m.SettingsKeysPage) },
      { path: 'share', loadComponent: () => import('./settings-share.page').then((m) => m.SettingsSharePage) },
      { path: 'consent', canDeactivate: [unsavedGuard], loadComponent: () => import('../consent/consent.page').then((m) => m.ConsentPage) },
      { path: 'persons', loadComponent: () => import('./settings-persons.page').then((m) => m.SettingsPersonsPage) },
      { path: 'mcp', loadComponent: () => import('./settings-mcp.page').then((m) => m.SettingsMcpPage) },
      // Former tabs: retention is a section of Project, per-project roles a column of Organisation > Members, the account is in the user menu.
      { path: 'retention', redirectTo: moved('/settings/project') },
      { path: 'team', redirectTo: moved('/organization') },
      { path: 'account', redirectTo: moved('/account') },
    ],
  },
] satisfies Routes;
