import { type AuthenticatedUser } from '@lume/protocol';

import { accountRequest } from '@/lib/account';
import { useAuthStore } from '@/stores/auth-store';

/** After something that changes who the person is here: their name, their company, their role. */
export async function refreshMe(): Promise<void> {
  useAuthStore.getState().setUser(await accountRequest<AuthenticatedUser>('/auth/me'));
}
