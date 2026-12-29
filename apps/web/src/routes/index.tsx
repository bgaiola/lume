import { createRoute, redirect } from '@tanstack/react-router';

import { Route as RootRoute } from './__root';

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/',
  // Which asks them to sign in if they have to.
  beforeLoad: () => {
    throw redirect({ to: '/dashboard' });
  },
});
