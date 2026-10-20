import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./login.page').then((m) => m.LoginPage) }] satisfies Routes;
