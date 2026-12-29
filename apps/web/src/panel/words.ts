import {
  erasedAccountName,
  type OrganizationRole,
  type SessionEvent,
  type SessionEventKind,
  type SessionOutcome,
  type SessionStatus,
} from '@lume/protocol';
import { formatBytes, t } from '@lume/ui';

import { ApiClientError } from '@/lib/api';

export const outcomes: Record<SessionOutcome, () => string> = {
  RESOLVED: () => t('Resuelto'),
  PENDING: () => t('Queda algo pendiente'),
  UNRESOLVED: () => t('Sin resolver'),
};

export const statuses: Record<SessionStatus, () => string> = {
  PENDING: () => t('Esperando al cliente'),
  ACTIVE: () => t('En curso'),
  ENDED: () => t('Finalizada'),
  CANCELLED: () => t('Caducada sin usarse'),
};

export const roles: Record<OrganizationRole, { name: () => string; detail: () => string }> = {
  OWNER: {
    name: () => t('Titular'),
    detail: () => t('Lo gestiona todo, también quién es titular.'),
  },
  ADMIN: {
    name: () => t('Administración'),
    detail: () => t('Gestiona personas, claves y todas las sesiones.'),
  },
  TECHNICIAN: {
    name: () => t('Soporte'),
    detail: () => t('Atiende a clientes y ve el historial de la empresa.'),
  },
};

const events: Record<SessionEventKind, () => string> = {
  SESSION_CREATED: () => t('Se crea la sesión'),
  CUSTOMER_JOINED: () => t('El cliente entra'),
  CUSTOMER_LEFT: () => t('El cliente sale'),
  HANDED_OVER: () => t('Sigue con la sesión otra persona'),
  SESSION_ENDED: () => t('Finaliza la sesión'),
  SHARE_STARTED: () => t('El cliente empieza a compartir'),
  SHARE_STOPPED: () => t('El cliente deja de compartir'),
  CONTROL_ALLOWED: () => t('El cliente permite usar el ratón y el teclado'),
  CONTROL_DENIED: () => t('El cliente no permite usar el ratón y el teclado'),
  CONTROL_ENDED: () => t('Termina el control'),
  CAPTURE_ALLOWED: () => t('El cliente permite guardar imágenes'),
  CAPTURE_DENIED: () => t('El cliente no permite guardar imágenes'),
  RECORD_ALLOWED: () => t('El cliente permite grabar en vídeo'),
  RECORD_DENIED: () => t('El cliente no permite grabar en vídeo'),
  RECORD_ENDED: () => t('Termina la grabación'),
  DISPLAY_ALLOWED: () => t('El cliente permite ver otro monitor'),
  DISPLAY_DENIED: () => t('El cliente no permite ver otro monitor'),
  CLIPBOARD_ALLOWED: () => t('El cliente permite compartir el portapapeles'),
  CLIPBOARD_DENIED: () => t('El cliente no permite compartir el portapapeles'),
  CLIPBOARD_ENDED: () => t('Se deja de compartir el portapapeles'),
  FILE_TO_CUSTOMER: () => t('El cliente recibe un archivo'),
  FILE_TO_TECHNICIAN: () => t('El técnico recibe un archivo'),
  VOICE_STARTED: () => t('Se abre un micrófono'),
  VOICE_ENDED: () => t('Se cierra un micrófono'),
  RATED: () => t('El cliente valora la sesión'),
};

const sources: Record<string, () => string> = {
  display: () => t('un monitor entero'),
  window: () => t('una ventana'),
  browser: () => t('una pestaña del navegador'),
  camera: () => t('la cámara del móvil'),
};

const reasons: Record<string, () => string> = {
  technician: () => t('la cierra el técnico'),
  expired: () => t('se acaba el tiempo'),
  integration: () => t('la cierra el programa que la abrió'),
  departure: () => t('quien la atendía deja la empresa'),
  empty: () => t('no queda nadie dentro'),
};

/** One line of the session's record, in words anybody understands. */
export function eventWords({ kind, actor, detail }: SessionEvent): string {
  if (kind === 'HANDED_OVER' && detail?.from && detail.to) {
    const from = personWords(detail.from);
    const to = personWords(detail.to);
    const by = personWords(detail.by ?? detail.from);
    if (by === from) {
      return t('{from} pasa la sesión a {to}', { from, to });
    }
    return by === to
      ? t('{to} sigue con la sesión de {from}', { from, to })
      : t('{by} pasa la sesión de {from} a {to}', { by, from, to });
  }
  const words =
    kind === 'VOICE_STARTED' || kind === 'VOICE_ENDED'
      ? actor === 'CUSTOMER'
        ? kind === 'VOICE_STARTED'
          ? t('El cliente abre su micrófono')
          : t('El cliente cierra su micrófono')
        : kind === 'VOICE_STARTED'
          ? t('El técnico abre su micrófono')
          : t('El técnico cierra su micrófono')
      : events[kind]();
  const extra = [
    detail?.fileName,
    detail?.fileSize === undefined ? null : formatBytes(detail.fileSize),
    detail?.source && sources[detail.source]?.(),
    detail?.reason && reasons[detail.reason]?.(),
  ].filter(Boolean);
  return extra.length > 0 ? `${words}: ${extra.join(', ')}` : words;
}

/** The API has one name for whoever erased their account. The rest are people's own. */
export function personWords(name: string): string {
  return name === erasedAccountName ? t('Cuenta eliminada') : name;
}

/** Of a finished session, or of one that is still going on. */
export function durationOf(startedAt: string | null, endedAt: string | null): string {
  if (!startedAt) {
    return '';
  }
  const seconds = (Date.parse(endedAt ?? new Date().toISOString()) - Date.parse(startedAt)) / 1000;
  return minutesWords(Math.max(1, Math.round(seconds / 60)));
}

export function minutesWords(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) {
    return t('{minutes} min', { minutes: rest });
  }
  return rest === 0
    ? t('{hours} h', { hours })
    : t('{hours} h {minutes} min', { hours, minutes: rest });
}

/** The API explains itself in English, for whoever integrates with it. */
export function problemWords(error: unknown): string {
  if (!(error instanceof ApiClientError)) {
    return t('No hay conexión con Lume. Comprueba tu red y vuelve a intentarlo.');
  }
  // The only ones the API writes for people: what is in the way, and how to go on.
  if (error.statusCode === 409) {
    return t(error.message);
  }
  if (error.statusCode === 403) {
    return t('Tu cuenta no tiene permiso para hacer esto.');
  }
  if (error.statusCode === 404) {
    return t('Ya no existe. Vuelve a cargar la página.');
  }
  if (error.statusCode === 429) {
    return t('Demasiados intentos seguidos. Espera un poco y vuelve a probar.');
  }
  return t('No se ha podido hacer. Vuelve a intentarlo.');
}
