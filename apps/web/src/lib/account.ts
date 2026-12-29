import { type AuthenticatedUser, type AuthSession } from '@lume/protocol';
import { redirect } from '@tanstack/react-router';

import { ApiClientError, apiRequest, type Requester, type RequestOptions } from './api';

import { useAuthStore } from '@/stores/auth-store';

/** Renewed with this much left, so that nobody is thrown out in the middle of something. */
const comfortableMs = 5 * 60 * 60_000;
const checkEveryMs = 10 * 60_000;

/** Nobody waits for longer than this to see the page where they sign in. */
const patienceMs = 4_000;
/** They left on purpose. Whatever the browser still keeps does not bring them back. */
const outKey = 'lume-out';

let renewing: Promise<boolean> | null = null;

/** A new token for this same person. False when they have to sign in again. */
export function renew(): Promise<boolean> {
  renewing ??= askForToken().finally(() => {
    renewing = null;
  });
  return renewing;
}

async function askForToken(): Promise<boolean> {
  const { accessToken, setSession, clear } = useAuthStore.getState();
  if (!accessToken && localStorage.getItem(outKey)) {
    return false;
  }
  try {
    const session = await apiRequest<AuthSession>('/auth/refresh', {
      method: 'POST',
      token: accessToken,
      signal: AbortSignal.timeout(patienceMs),
    });
    // They may have left while it was on its way.
    if (localStorage.getItem(outKey)) {
      return false;
    }
    setSession(session);
    return true;
  } catch (error) {
    if (error instanceof ApiClientError && error.statusCode === 401) {
      clear();
    }
    return false;
  }
}

export function signIn(session: AuthSession): void {
  localStorage.removeItem(outKey);
  useAuthStore.getState().setSession(session);
}

/** Out of this browser at once, and out of the service as soon as it answers. */
export async function signOut(): Promise<void> {
  const { accessToken, clear } = useAuthStore.getState();
  localStorage.setItem(outKey, '1');
  clear();
  try {
    await apiRequest('/auth/logout', { method: 'POST', token: accessToken, keepalive: true });
  } catch {
    // Without a network, this browser stays out anyway.
  }
}

const failedWith = (error: unknown, status: number): boolean =>
  error instanceof ApiClientError && error.statusCode === status;

const signedRequest: Requester = async <T>(path: string, options?: RequestOptions) => {
  const send = () =>
    apiRequest<T>(path, { ...options, token: useAuthStore.getState().accessToken });
  try {
    return await send();
  } catch (error) {
    if (failedWith(error, 401) && (await renew())) {
      return send();
    }
    throw error;
  }
};

/** Asks the API for something as the person who is signed in. */
export const accountRequest: Requester = async (path, options) => {
  try {
    return await signedRequest(path, options);
  } catch (error) {
    if (failedWith(error, 403)) {
      // Somebody may have changed what they can do here, and this page does not know it yet.
      void refreshMe().catch(() => undefined);
    }
    throw error;
  }
};

/** After something that changes who the person is here: their name, their company, their role. */
export async function refreshMe(): Promise<void> {
  const me = await signedRequest<AuthenticatedUser>('/auth/me');
  const { user, setUser } = useAuthStore.getState();
  // By the time it arrives they may have left, or be somebody else.
  if (user?.id === me.id) {
    setUser(me);
  }
}

/** Goes with every page that needs an account. Afterwards they come back to it. */
export async function requireAccount({
  location,
}: {
  location: { pathname: string };
}): Promise<void> {
  if (!useAuthStore.getState().isAuthenticated() && !(await renew())) {
    throw redirect({ to: '/login', search: { next: location.pathname } });
  }
}

/** While the panel is open, the person stays signed in. */
export function keepSignedIn(): void {
  const check = () => {
    const { accessTokenExpiresAt, isAuthenticated } = useAuthStore.getState();
    if (isAuthenticated() && Date.parse(accessTokenExpiresAt ?? '') - Date.now() < comfortableMs) {
      void renew();
    }
  };
  check();
  if (useAuthStore.getState().isAuthenticated()) {
    void refreshMe().catch(() => undefined);
  }
  setInterval(check, checkEveryMs);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      check();
    }
  });
  // Coming in or going out in another tab is done here as well.
  window.addEventListener('storage', ({ key }) => {
    if (key === useAuthStore.persist.getOptions().name) {
      void useAuthStore.persist.rehydrate();
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Where they were going before signing in                                    */
/* -------------------------------------------------------------------------- */

const nextKey = 'lume-next';

/** Only pages of this panel. Anything else would be an open door to other sites. */
export const isOurs = (path: string | undefined): path is string =>
  path !== undefined && /^\/(?![/\\])[\w/.-]*$/.test(path);

/** The link in the e-mail opens another tab. Both share this. */
export function rememberNext(path: string | undefined): void {
  if (isOurs(path)) {
    localStorage.setItem(nextKey, JSON.stringify({ path, at: Date.now() }));
  } else {
    localStorage.removeItem(nextKey);
  }
}

export function takeNext(): string {
  try {
    const saved = JSON.parse(localStorage.getItem(nextKey) ?? 'null') as {
      path?: string;
      at?: number;
    } | null;
    localStorage.removeItem(nextKey);
    if (saved && isOurs(saved.path) && Date.now() - (saved.at ?? 0) < 30 * 60_000) {
      return saved.path;
    }
  } catch {
    // Damaged, or not there.
  }
  return '/dashboard';
}
