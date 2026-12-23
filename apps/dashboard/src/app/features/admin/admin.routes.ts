import { Routes } from '@angular/router';

/** Administration (instance operator): a layout with tabs, one page per tab. Mounted at `/admin` behind `operatorGuard`. */
export default [
  {
    path: '',
    loadComponent: () => import('./admin.layout').then((m) => m.AdminLayout),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'overview' },
      { path: 'overview', title: 'admin.tab.overview', loadComponent: () => import('./admin-overview.page').then((m) => m.AdminOverviewPage) },
      { path: 'organizations', title: 'admin.tab.organizations', loadComponent: () => import('./admin-orgs.page').then((m) => m.AdminOrgsPage) },
      { path: 'organizations/:id', title: 'admin.tab.organizations', loadComponent: () => import('./admin-org.page').then((m) => m.AdminOrgPage) },
      { path: 'plans', title: 'admin.tab.plans', loadComponent: () => import('./admin-plans.page').then((m) => m.AdminPlansPage) },
      { path: 'billing', title: 'admin.tab.billing', loadComponent: () => import('./admin-billing.page').then((m) => m.AdminBillingPage) },
      { path: 'ai', title: 'admin.tab.ai', loadComponent: () => import('./admin-ai.page').then((m) => m.AdminAiPage) },
      { path: 'contracts', title: 'admin.tab.contracts', loadComponent: () => import('./admin-contracts.page').then((m) => m.AdminContractsPage) },
      { path: 'domains', title: 'admin.tab.domains', loadComponent: () => import('./admin-domains.page').then((m) => m.AdminDomainsPage) },
      { path: 'licenses', title: 'admin.tab.licenses', loadComponent: () => import('./admin-licenses.page').then((m) => m.AdminLicensesPage) },
      { path: '**', redirectTo: 'overview' },
    ],
  },
] satisfies Routes;
