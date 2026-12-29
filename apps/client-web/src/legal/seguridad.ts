import { type LegalDocument } from './document';

import { COMPANY } from '@/lib/company';

const abuse = `[${COMPANY.supportEmail}](mailto:${COMPANY.supportEmail}?subject=${encodeURIComponent('Abuso con Lume')})`;
const flaw = `[${COMPANY.supportEmail}](mailto:${COMPANY.supportEmail}?subject=${encodeURIComponent('Fallo de seguridad en Lume')})`;

/** Also the policy that `/.well-known/security.txt` points to. */
export const seguridad: LegalDocument = {
  title: 'Seguridad y abusos',
  intro:
    'Qué hacer si crees que te están engañando, cómo está protegida una sesión y cómo avisarnos de un fallo.',
  sections: [
    {
      title: 'Si crees que te están engañando',
      blocks: [
        'Ningún banco, ni la policía, ni una empresa de informática te llama para entrar en tu equipo. Si te está pasando:',
        {
          type: 'ordered',
          items: [
            'Corta. Pulsa Salir en Lume o cierra la ventana. Si no puedes, apaga el ordenador o quita la conexión a internet.',
            'Cuelga el teléfono. No importa lo que te digan.',
            'Llama a tu banco, al número que está en tu tarjeta, si has abierto su página o has dado alguna clave.',
            'Llama al 017, la línea gratuita de ayuda en ciberseguridad de INCIBE. Te dirán cómo revisar el equipo y dónde denunciar.',
            `Escríbenos a ${abuse} con el código de la sesión o la hora. Cerraremos esa cuenta si se confirma.`,
          ],
        },
      ],
    },
    {
      title: 'Cómo está protegida una sesión',
      blocks: [
        {
          type: 'list',
          items: [
            'El código vale para una sola sesión, caduca a los 15 minutos si nadie entra y deja de servir al terminar.',
            'Ver, usar el ratón y el teclado, capturar, grabar, usar el portapapeles y cambiar de monitor son permisos distintos. Cada uno se pide y se puede negar.',
            'El ratón y el teclado se devuelven en cualquier momento, y mientras se graba hay un aviso a la vista en los dos lados.',
            'La imagen, la voz, los mensajes y los archivos van cifrados entre los dos equipos. Si hace falta un repetidor, solo mueve datos que no puede abrir.',
            'Los archivos que se reciben se guardan cuando tú lo decides y nunca se abren solos.',
            'La aplicación no se queda en marcha esperando a nadie. Al cerrarla, no hay forma de entrar.',
            'Una sesión dura 4 horas como máximo.',
            'De cada permiso queda constancia en un registro que nadie puede modificar, tampoco nosotros desde el programa.',
          ],
        },
      ],
    },
    {
      title: 'Cómo está protegido el servicio',
      blocks: [
        {
          type: 'list',
          items: [
            'Se entra sin contraseña, con un código o un enlace que caducan en 15 minutos y valen una vez. Cada persona ve desde dónde tiene su cuenta abierta y puede cerrarla.',
            'Cada persona puede activar la verificación en dos pasos: además del código del correo, hace falta el de su teléfono. Quien administra una empresa ve quién la usa.',
            'Cada empresa ve solo sus sesiones. Quien sale de un equipo pierde el acceso en el acto.',
            'Las claves para otros programas se enseñan una sola vez y se guardan de forma que nadie puede leerlas.',
            'Los datos están en Alemania, con una copia diaria cifrada fuera de ese servidor.',
            'Todas las conexiones van cifradas.',
          ],
        },
      ],
    },
    {
      title: 'Si has encontrado un fallo de seguridad',
      blocks: [
        `Cuéntanoslo en ${flaw} antes que a nadie. Dinos qué has visto, en qué versión y cómo se repite. Puedes escribir en español, inglés o portugués.`,
        {
          type: 'list',
          items: [
            'Te contestamos en 5 días laborables y te contamos qué vamos a hacer.',
            'Corregimos los fallos de seguridad sin coste para nadie y lo publicamos cuando la corrección está disponible, con tu nombre si quieres.',
            'Si actúas de buena fe, no emprenderemos acciones contra ti: usa tus propias cuentas, no toques datos de otras personas, no interrumpas el servicio y danos un tiempo razonable antes de hacerlo público.',
          ],
        },
      ],
    },
    {
      title: 'Versiones con soporte',
      blocks: [
        'En el navegador siempre se usa la última versión. En el ordenador corregimos la última aplicación publicada, y pasar a ella es gratis. La versión de cada sistema está en la [página de descargas](/#descargas).',
      ],
    },
  ],
};
