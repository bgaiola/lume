import { type ApiKeysResponse, type MembersResponse } from '@lume/protocol';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { accountRequest } from '@/lib/account';

/** Both are only for whoever runs the company. The API refuses anybody else. */
export const membersKey = ['company', 'members'];
export const apiKeysKey = ['company', 'api-keys'];

export function useMembers(): UseQueryResult<MembersResponse> {
  return useQuery({
    queryKey: membersKey,
    queryFn: () => accountRequest<MembersResponse>('/organizations/me/members'),
  });
}

export function useApiKeys(): UseQueryResult<ApiKeysResponse> {
  return useQuery({
    queryKey: apiKeysKey,
    queryFn: () => accountRequest<ApiKeysResponse>('/organizations/me/api-keys'),
  });
}
