import {
  type ApiError,
  type DesktopVersionsResponse,
  type JoinSessionRequest,
  type JoinSessionResponse,
  type RateSessionRequest,
  type SessionInfoResponse,
} from '@lume/protocol';
import { t } from '@lume/ui';
import { type ReportEvents } from '@lume/webrtc';

import { env } from './env';

export const API_BASE = `${env.apiUrl.replace(/\/$/, '')}/v1`;

/** What to tell the customer for each way the service can say no, and what to do next. */
function explain(status: number): string {
  switch (status) {
    case 404:
      return t('Este código no existe. Compruébalo con tu técnico.');
    case 409:
    case 410:
      return t('Esta sesión ya ha terminado. Pide un código nuevo a tu técnico.');
    case 429:
      return t('Demasiados intentos seguidos. Espera un minuto y vuelve a probar.');
    default:
      return status >= 500
        ? t('El servicio no responde ahora mismo. Vuelve a intentarlo en un momento.')
        : t('No se ha podido entrar. Vuelve a intentarlo.');
  }
}

export class ApiClientError extends Error {
  constructor(readonly statusCode: number) {
    super(explain(statusCode));
    this.name = 'ApiClientError';
  }

  /** Trying again later could work. */
  get passing(): boolean {
    return this.statusCode === 0 || this.statusCode === 429 || this.statusCode >= 500;
  }
}

/** The service could not even be reached. */
export class OfflineError extends Error {
  constructor() {
    super(t('No hay conexión con Lume. Comprueba tu conexión a internet.'));
    this.name = 'OfflineError';
  }
}

export const canRetry = (error: unknown): boolean =>
  !(error instanceof ApiClientError) || error.passing;

async function apiRequest<T>(
  path: string,
  { json, token, keepalive }: { json?: unknown; token?: string; keepalive?: boolean } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      signal: AbortSignal.timeout(20_000),
      method: json === undefined ? 'GET' : 'POST',
      keepalive,
      headers: {
        ...(json === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  } catch {
    throw new OfflineError();
  }
  if (!response.ok) {
    const envelope = (await response.json().catch(() => null)) as Partial<ApiError> | null;
    throw new ApiClientError(envelope?.statusCode ?? response.status);
  }
  return (await response.json().catch(() => null)) as T;
}

const path = (code: string) => `/sessions/${encodeURIComponent(code)}`;

export const fetchSessionInfo = (code: string): Promise<SessionInfoResponse> =>
  apiRequest(`${path(code)}/info`);

export const joinSession = (
  code: string,
  request: JoinSessionRequest,
): Promise<JoinSessionResponse> => apiRequest(`${path(code)}/join`, { json: request });

export const rateSession = (
  code: string,
  feedbackToken: string,
  rating: RateSessionRequest,
): Promise<unknown> =>
  apiRequest(`${path(code)}/rating`, { json: rating, token: feedbackToken });

export const fetchVersions = (): Promise<DesktopVersionsResponse> =>
  apiRequest('/downloads/desktop/versions');

/** The record of what was allowed. It is this device that knows. */
export const reportAs =
  (code: string, joinToken: string): ReportEvents =>
  async (events, { closing }) => {
    try {
      await apiRequest(`${path(code)}/events`, {
        json: { events },
        token: joinToken,
        keepalive: closing,
      });
      return 'saved';
    } catch (error) {
      return canRetry(error) ? 'retry' : 'refused';
    }
  };
