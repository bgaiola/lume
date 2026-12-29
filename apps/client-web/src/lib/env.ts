import { isDesktop } from './desktop-share';

interface AppEnv {
  apiUrl: string;
}

function readVar(key: string, fallback: string): string {
  const value = (import.meta.env as Record<string, string | undefined>)[key];
  return value && value.length > 0 ? value : fallback;
}

export const env: AppEnv = {
  apiUrl: readVar(
    'VITE_CLIENT_API_URL',
    import.meta.env.PROD ? 'https://api.lumeapp.es' : 'http://localhost:3000',
  ),
};

/** Where a code is written. */
export const homePath = isDesktop ? window.location.pathname : '/';
/** Where a session is opened. */
export const sessionPath = (code: string): string => (isDesktop ? `?code=${code}` : `/${code}`);
