import { type AuthenticatedUser } from '@lume/protocol';
import { QueryClient } from '@tanstack/react-query';

import { ApiClientError } from './api';

import { useAuthStore } from '@/stores/auth-store';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => {
        // Do not retry 4xx responses; the user / payload is wrong, not the server.
        if (error instanceof ApiClientError && error.statusCode >= 400 && error.statusCode < 500) {
          return false;
        }
        return failureCount < 2;
      },
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: false,
    },
  },
});

/**
 * What the panel knows was told to one person, for what they are in one
 * company. When any of that changes, in this tab or in another, nothing of it
 * stays, whatever page is open.
 */
export function forgetBetweenPeople(): void {
  const standing = (user: AuthenticatedUser | null) =>
    user && [user.id, user.organizationId, user.role].join();
  useAuthStore.subscribe(({ user }, { user: before }) => {
    if (standing(user) === standing(before)) {
      return;
    }
    if (user) {
      void queryClient.resetQueries();
    } else {
      // They may be in the middle of a session. What is in front of them goes on.
      queryClient.clear();
    }
  });
}
