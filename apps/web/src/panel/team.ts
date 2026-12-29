import { type MembersResponse } from '@lume/protocol';
import { useQuery } from '@tanstack/react-query';

import { accountRequest } from '@/lib/account';
import { useAuthStore } from '@/stores/auth-store';

export const membersKey = ['company', 'members'];

/** Everybody in the company of whoever is signed in. */
export function useMembers({ enabled = true, staleTime = 0 } = {}) {
  const inCompany = useAuthStore((state) => Boolean(state.user?.organizationId));
  return useQuery({
    queryKey: membersKey,
    queryFn: () => accountRequest<MembersResponse>('/organizations/me/members'),
    enabled: enabled && inCompany,
    staleTime,
  });
}
