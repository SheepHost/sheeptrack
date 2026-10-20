import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./organization.page').then((m) => m.OrganizationPage) }] satisfies Routes;
