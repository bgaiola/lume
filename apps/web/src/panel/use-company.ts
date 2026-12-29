import { type Organization } from '@lume/protocol';
import { useQuery } from '@tanstack/react-query';

import { accountRequest } from '@/lib/account';
import { useAuthStore } from '@/stores/auth-store';

/** The company of whoever is signed in, if they have one. */
export function useCompany() {
  const id = useAuthStore((state) => state.user?.organizationId ?? null);
  const query = useQuery({
    queryKey: ['company', id],
    queryFn: () => accountRequest<Organization>('/organizations/me'),
    enabled: id !== null,
    staleTime: 5 * 60_000,
  });
  return { ...query, company: id ? query.data : undefined };
}
