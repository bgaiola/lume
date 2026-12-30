import { type LegalDocument } from './document';

import { COMPANY } from '@/lib/company';

/**
 * Article 22.2 of the LSSI: what is strictly needed asks for no permission,
 * but has to be explained. A test looks for every name in the code here.
 */
export const cookies: LegalDocument = {
  title: 'Cookies',
  intro:
    'Lume solo guarda en tu navegador lo que necesita para funcionar. No hay cookies de analítica ni de publicidad, y por eso no ves ningún aviso para aceptarlas.',
  sections: [
    {
      title: 'Si alguien te ayuda con Lume',
      blocks: [
        {
          type: 'table',
          head: ['Nombre', 'Para qué sirve', 'Hasta cuándo'],
          rows: [
            [
              'lume-seat- y el código',
              'Tu sitio en la sesión, para volver a ella si la página se recarga o se corta la conexión.',
              'El final de la sesión, y nunca más de 6 horas.',
            ],
            [
              'lume-chat- y el código',
              'La conversación de esa sesión, para no perderla al recargar.',
              'Hasta que cierras la pestaña.',
            ],
            [
              'lume-scratch',
              'Los archivos que estás recibiendo, mientras los guardas.',
              'Hasta que cierras la página. Lo que quede se borra en la visita siguiente.',
            ],
            ['lume-language', 'El idioma que has elegido.', 'Hasta que eliges otro.'],
          ],
        },
      ],
    },
    {
      title: 'Si das soporte con Lume',
      blocks: [
        {
          type: 'table',
          head: ['Nombre', 'Para qué sirve', 'Hasta cuándo'],
          rows: [
            [
              'lume_session (cookie)',
              'Mantiene tu cuenta abierta. Solo la puede leer nuestro servidor.',
              '30 días sin usar Lume y 180 como máximo, o hasta que cierras la sesión.',
            ],
            [
              'lume-auth',
              'Tu nombre, tu correo y el pase con el que el panel pide tus datos. El pase se renueva cada 8 horas.',
              'Hasta que cierras la sesión.',
            ],
            [
              'lume-out',
              'Recuerda que has cerrado la sesión, para que otra pestaña no la abra.',
              'Hasta que vuelves a entrar.',
            ],
            [
              'lume-next',
              'La página que querías ver antes de identificarte.',
              'Hasta que llegas a ella, y nunca más de 30 minutos.',
            ],
            [
              'lume-acceso- y el código',
              'El permiso para entrar en una sesión que has abierto desde otro programa.',
              'Hasta que cierras la pestaña.',
            ],
            [
              'lume-room-panel',
              'El ancho de la barra lateral de la sesión, y si la has escondido.',
              'Hasta que borras los datos del navegador.',
            ],
            [
              'lume-chat-, lume-scratch y lume-language',
              'La conversación, las grabaciones y los archivos mientras se guardan, y el idioma, igual que para tu cliente.',
              'Lo mismo que en la tabla anterior.',
            ],
          ],
        },
      ],
    },
    {
      title: 'De otras empresas',
      blocks: [
        'Cloudflare protege el servicio y, si detecta un ataque, puede poner una cookie suya para distinguir a las personas de los programas automáticos. Su nombre empieza por «cf» o «__cf» y dura como mucho un año. No sirve para seguirte por otras páginas.',
      ],
    },
    {
      title: 'Cómo borrarlo',
      blocks: [
        'En los ajustes de tu navegador, dentro de privacidad, puedes borrar los datos de lumeapp.es y de app.lumeapp.es. Si lo haces durante una sesión, tendrás que volver a entrar con el código. Si das soporte, tendrás que identificarte otra vez.',
        `Si algún día quisiéramos guardar algo que no fuera necesario, te lo preguntaríamos antes. Dudas: [${COMPANY.privacyEmail}](mailto:${COMPANY.privacyEmail}).`,
      ],
    },
  ],
};
