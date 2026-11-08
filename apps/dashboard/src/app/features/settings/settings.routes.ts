import { Routes } from '@angular/router';

export default [
  {
    path: '',
    loadComponent: () => import('./settings.page').then((m) => m.SettingsPage),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'project' },
      { path: 'project', loadComponent: () => import('./settings-project.page').then((m) => m.SettingsProjectPage) },
      { path: 'install', loadComponent: () => import('./settings-install.page').then((m) => m.SettingsInstallPage) },
      { path: 'keys', loadComponent: () => import('./settings-keys.page').then((m) => m.SettingsKeysPage) },
      { path: 'mcp', loadComponent: () => import('./settings-mcp.page').then((m) => m.SettingsMcpPage) },
      { path: 'team', loadComponent: () => import('./settings-team.page').then((m) => m.SettingsTeamPage) },
      { path: 'retention', loadComponent: () => import('./settings-retention.page').then((m) => m.SettingsRetentionPage) },
      { path: 'account', loadComponent: () => import('./settings-account.page').then((m) => m.SettingsAccountPage) },
    ],
  },
] satisfies Routes;
