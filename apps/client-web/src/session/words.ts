import { type AssistanceKind } from '@lume/protocol';
import { t } from '@lume/ui';
import { type LumeDisconnectReason, type Question } from '@lume/webrtc';

/**
 * What each permission means, in the customer's words: what they are asked,
 * what will happen if they say yes, and how it reads while it lasts.
 */
export const permissions: Record<
  AssistanceKind,
  {
    question: (technician: string, question: Question) => string;
    detail: () => string;
    active: () => string;
    stop: () => string;
  }
> = {
  control: {
    question: (technician) =>
      t('¿Dejas que {technician} use el ratón y el teclado de este equipo?', { technician }),
    detail: () => t('Tú también podrás usarlos. Puedes quitarle el control en cualquier momento.'),
    active: () => t('Puede usar el ratón y el teclado'),
    stop: () => t('Quitar el control'),
  },
  capture: {
    question: (technician) =>
      t('¿Dejas que {technician} guarde imágenes de lo que compartes?', { technician }),
    detail: () => t('Se guardan en su ordenador.'),
    active: () => t('Puede guardar imágenes'),
    stop: () => t('Ya no'),
  },
  record: {
    question: (technician) =>
      t('¿Dejas que {technician} grabe en vídeo lo que compartes?', { technician }),
    detail: () => t('El vídeo se guarda en su ordenador, sin sonido.'),
    active: () => t('Está grabando en vídeo'),
    stop: () => t('Parar la grabación'),
  },
  display: {
    question: (technician, { display }) =>
      t('¿Dejas que {technician} vea también {monitor}?', {
        technician,
        monitor: display?.title ?? t('otro monitor'),
      }),
    detail: () => t('Verá todo lo que aparezca en ese monitor.'),
    active: () => t('Puede ver otro monitor'),
    stop: () => t('Ya no'),
  },
  clipboard: {
    question: (technician) =>
      t('¿Dejas que {technician} copie y pegue texto entre los dos equipos?', { technician }),
    detail: () =>
      t('Lo que copies aquí podrá llegar a su ordenador. No copies contraseñas mientras dure.'),
    active: () => t('Compartes lo que copias y pegas'),
    stop: () => t('Dejar de compartirlo'),
  },
};

export interface Trouble {
  text: string;
  /** Opening Lume as administrator would solve it. */
  elevate?: boolean;
}

/** What went wrong when allowing something, and what to do about it. */
export function troubleWords(error: unknown): Trouble | null {
  const message = error instanceof Error ? error.message : String(error);
  const has = (part: string) => message.includes(part);
  if (has('Elevated window')) {
    return {
      text: t('Esa ventana es de un programa abierto como administrador, y Lume no puede tocarla.'),
      elevate: true,
    };
  }
  if (has('Application not allowed')) {
    return { text: t('Tu Mac no permite usar ese programa a distancia. Prueba con otro.') };
  }
  if (has('App control permission required')) {
    return {
      text: t(
        'Falta un permiso de tu Mac. Abre Ajustes del Sistema > Privacidad y seguridad > Anulación de las protecciones del sistema y las apps, activa Lume y elige «Eludir las protecciones del sistema». Después, dile al técnico que vuelva a pedirlo.',
      ),
    };
  }
  if (has('Accessibility permission required')) {
    return {
      text: t(
        'Falta un permiso de tu Mac. Abre Ajustes del Sistema > Privacidad y seguridad > Accesibilidad (en macOS 27.0 a 27.2, Control del dispositivo y acceso a los datos) y activa Lume. Después, dile al técnico que vuelva a pedirlo.',
      ),
    };
  }
  if (has('Input permission required')) {
    return {
      text: t(
        'Tu Mac todavía no deja usar el ratón y el teclado. Cierra Lume, ábrelo de nuevo y vuelve a entrar con el mismo código.',
      ),
    };
  }
  if (has('Screen recording permission required')) {
    return {
      text: t(
        'Falta un permiso de tu Mac. Abre Ajustes del Sistema > Privacidad y seguridad > Grabación de pantalla y del audio del sistema y activa Lume. Después, vuelve a abrirlo.',
      ),
    };
  }
  if (has('Local approval required')) {
    return { text: t('Haz clic en la ventana de Lume y vuelve a pulsar Permitir.') };
  }
  if (has('SLOW')) {
    return { text: t('Se ha quitado el control porque este equipo tarda en responder.') };
  }
  // Nothing copied yet, or a permission that ended while it was being used.
  if (has('No text in clipboard') || has('Permission ended') || has('Session ended')) {
    return null;
  }
  return { text: t('No se ha podido. Dile al técnico que vuelva a pedirlo.') };
}

export const endings: Record<
  LumeDisconnectReason,
  { title: () => string; detail: () => string; comeBack: boolean; rate: boolean }
> = {
  user: {
    title: () => t('Has salido de la sesión'),
    detail: () => t('Ya no compartes nada. Si ha sido sin querer, puedes volver.'),
    comeBack: true,
    rate: true,
  },
  ended: {
    title: () => t('La sesión ha terminado'),
    detail: () => t('Ya no compartes nada y el código ha dejado de servir.'),
    comeBack: false,
    rate: true,
  },
  expired: {
    title: () => t('Se ha acabado el tiempo de la sesión'),
    detail: () => t('Si necesitas seguir, pide otro código al técnico.'),
    comeBack: false,
    rate: true,
  },
  'host-left': {
    title: () => t('El técnico no ha vuelto'),
    detail: () => t('Ya no compartes nada. Si vuelve, puedes entrar otra vez.'),
    comeBack: true,
    rate: true,
  },
  replaced: {
    title: () => t('Has abierto la sesión en otra ventana'),
    detail: () => t('Sigue allí. Esta ya puedes cerrarla.'),
    comeBack: false,
    rate: false,
  },
  busy: {
    title: () => t('Esta sesión ya está abierta en otro sitio'),
    detail: () =>
      t(
        'Ciérrala en el otro dispositivo o ventana. Aquí se volverá a intentar cada pocos segundos.',
      ),
    comeBack: true,
    rate: false,
  },
  // Only the technician's side ends like this.
  'handed-over': {
    title: () => t('Has salido de la sesión'),
    detail: () => t('Ya no compartes nada. Si ha sido sin querer, puedes volver.'),
    comeBack: true,
    rate: false,
  },
  refused: {
    title: () => t('No se ha podido entrar'),
    detail: () => t('Pide otro código al técnico.'),
    comeBack: true,
    rate: false,
  },
  'connection-lost': {
    title: () => t('Se ha perdido la conexión'),
    detail: () => t('Comprueba tu conexión a internet y vuelve a entrar.'),
    comeBack: true,
    rate: false,
  },
};
