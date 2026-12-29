import { BrokenPage } from '@lume/ui';
import { createRouter } from '@tanstack/react-router';

import { MissingPage } from './components/layout/missing-page';
import { Route as RootRoute } from './routes/__root';
import { Route as SettingsRoute } from './routes/ajustes';
import { Route as AuthCallbackRoute } from './routes/auth.callback';
import { Route as DashboardRoute } from './routes/dashboard';
import { Route as TeamRoute } from './routes/equipo';
import { Route as IndexRoute } from './routes/index';
import { Route as InvitationRoute } from './routes/invitacion.$token';
import { Route as LoginRoute } from './routes/login';
import { Route as SessionDetailRoute } from './routes/sesiones.$id';
import { Route as SessionLiveRoute } from './routes/session.$code';
import { Route as SessionNewRoute } from './routes/session.new';

const routeTree = RootRoute.addChildren([
  IndexRoute,
  LoginRoute,
  AuthCallbackRoute,
  InvitationRoute,
  DashboardRoute,
  SessionDetailRoute,
  SessionNewRoute,
  SessionLiveRoute,
  TeamRoute,
  SettingsRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: false,
  scrollRestoration: true,
  defaultErrorComponent: BrokenPage,
  defaultNotFoundComponent: MissingPage,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
  /** Goes along with a step, and never in the address. */
  interface HistoryState {
    /** What was being looked for in the history, to go back to it. */
    list?: import('./routes/dashboard').Search;
    /** Whom an invitation is for. */
    email?: string;
  }
}
