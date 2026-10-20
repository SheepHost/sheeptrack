import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./invitation.page').then((m) => m.InvitationPage) }] satisfies Routes;
