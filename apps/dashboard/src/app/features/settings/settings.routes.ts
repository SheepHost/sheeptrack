import { Routes } from '@angular/router';

export default [
  {
    path: '',
    loadComponent: () => import('./settings.page').then((m) => m.SettingsPage),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'project' },
      { path: 'project', loadComponent: () => import('./settings-project.page').then((m) => m.SettingsProjectPage) },
      { path: 'keys', loadComponent: () => import('./settings-keys.page').then((m) => m.SettingsKeysPage) },
      { path: 'team', loadComponent: () => import('./settings-team.page').then((m) => m.SettingsTeamPage) },
      { path: 'retention', loadComponent: () => import('./settings-retention.page').then((m) => m.SettingsRetentionPage) },
    ],
  },
] satisfies Routes;
