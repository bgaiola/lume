import { type AssistanceKind } from '@lume/protocol';
import { t } from '@lume/ui';
import { type LumeDisconnectReason } from '@lume/webrtc';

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
