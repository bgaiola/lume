import { type ActionRefusal, type AssistanceKind, type ClipboardFailure } from '@lume/protocol';
import { t } from '@lume/ui';
import { type LumeDisconnectReason } from '@lume/webrtc';

import { type RoomAccess } from './access';

import { ApiClientError } from '@/lib/api';

/** What is told to the technician about each permission. `{peer}` starts the sentence. */
export const permissionWords: Record<
  AssistanceKind,
  { denied: (peer: string) => string; withdrawn: (peer: string) => string }
> = {
  control: {
    denied: (peer) => t('{peer} no ha permitido controlar el equipo.', { peer }),
    withdrawn: (peer) => t('{peer} ha retirado el control.', { peer }),
  },
  capture: {
    denied: (peer) => t('{peer} no ha permitido capturar la pantalla.', { peer }),
    withdrawn: (peer) => t('{peer} ha retirado el permiso para capturar.', { peer }),
  },
  record: {
    denied: (peer) => t('{peer} no ha permitido grabar.', { peer }),
    withdrawn: (peer) => t('{peer} ha parado la grabación.', { peer }),
  },
  display: {
    denied: (peer) => t('{peer} no ha permitido ver ese monitor.', { peer }),
    withdrawn: (peer) => t('{peer} no ha permitido ver ese monitor.', { peer }),
  },
  clipboard: {
    denied: (peer) => t('{peer} no ha permitido compartir el portapapeles.', { peer }),
    withdrawn: (peer) => t('{peer} ha dejado de compartir el portapapeles.', { peer }),
  },
};

/** Why the text did not get from one computer to the other. */
export const clipboardWords: Record<ClipboardFailure, (peer: string) => string> = {
  unchanged: (peer) => t('No se ha copiado texto nuevo en el equipo de {peer}.', { peer }),
  empty: (peer) => t('No hay texto en el portapapeles de {peer}.', { peer }),
  long: (peer) =>
    t('Lo copiado es demasiado largo para traerlo. Pídele a {peer} que te lo envíe como archivo.', {
      peer,
    }),
  unavailable: (peer) => t('No se ha podido leer el portapapeles de {peer}.', { peer }),
  unpasted: (peer) => t('No se ha pegado: el portapapeles de {peer} no responde.', { peer }),
};

/** Why the session could not be ended, and what to do. */
export function endProblem(error: unknown, { scope }: RoomAccess): string {
  if (!(error instanceof ApiClientError) || error.statusCode !== 401) {
    return t('No se ha podido finalizar. Comprueba tu conexión y vuelve a intentarlo.');
  }
  return scope === 'account'
    ? t(
        'Has salido de tu cuenta en este navegador. Entra de nuevo desde otra pestaña y vuelve a intentarlo aquí.',
      )
    : t('El acceso a esta sesión ha caducado.');
}

/** Why something was not done on the other computer, although control goes on. */
export const refusalWords: Record<ActionRefusal, (peer: string) => string> = {
  elevated: (peer) =>
    t(
      'Esa ventana es de un programa con permisos de administrador. {peer} tiene que pulsar «Reabrir como administrador» en Lume.',
      { peer },
    ),
  application: (peer) => t('{peer} no ha permitido usar ese programa a distancia.', { peer }),
  lume: (peer) =>
    t('{peer} tiene delante la ventana de Lume. Haz clic en el programa donde quieres escribir.', {
      peer,
    }),
};

/** Why the session is over, for the technician. */
export const endings: Record<LumeDisconnectReason, () => string> = {
  user: () => t('Has salido de la sesión.'),
  ended: () => t('La sesión ha terminado para los dos.'),
  expired: () => t('Se ha agotado el tiempo de la sesión.'),
  'host-left': () => t('Has salido de la sesión.'),
  replaced: () => t('Has abierto esta sesión en otra ventana. Sigue allí.'),
  busy: () => t('Esta sesión ya está abierta en otra ventana.'),
  'handed-over': () => t('Otra persona de tu empresa sigue con la sesión.'),
  refused: () => t('El acceso a esta sesión ha caducado.'),
  'connection-lost': () => t('Se ha perdido la conexión.'),
};
