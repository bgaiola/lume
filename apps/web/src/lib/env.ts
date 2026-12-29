/**
 * Browser-side environment lookup.
 *
 * Vite exposes only variables prefixed with `VITE_`. We collapse them into
 * a small typed object so the rest of the app reads from one place.
 */

interface AppEnv {
  apiUrl: string;
  clientPublicUrl: string;
}

function readVar(key: string, fallback: string): string {
  const value = (import.meta.env as Record<string, string | undefined>)[key];
  return value && value.length > 0 ? value : fallback;
}

const live = import.meta.env.PROD;

export const env: AppEnv = {
  apiUrl: readVar('VITE_API_URL', live ? 'https://api.lumeapp.es' : 'http://localhost:3000'),
  clientPublicUrl: readVar(
    'VITE_CLIENT_PUBLIC_URL',
    live ? 'https://lumeapp.es' : 'http://localhost:5174',
  ),
};
