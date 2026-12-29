import { type LegalDocument } from './document';

import { COMPANY, formattedAddress } from '@/lib/company';
import { plans } from '@/lib/plans';

const mail = `[${COMPANY.supportEmail}](mailto:${COMPANY.supportEmail})`;

/**
 * Sold to companies and professionals only. Selling to consumers would bring
 * the right of withdrawal and its button, prices with VAT, and more.
 */
export const condiciones: LegalDocument = {
  title: 'Condiciones de contratación',
  intro:
    'Lo que se contrata con Lume, cuánto cuesta, cómo se deja y qué le toca a cada parte. Puedes guardarlas o imprimirlas desde el navegador.',
  sections: [
    {
      title: 'Partes',
      blocks: [
        `Presta el servicio ${COMPANY.legalName}, con NIF ${COMPANY.taxId} y domicilio en ${formattedAddress()} (el Proveedor). Lo contrata una empresa o un profesional para su actividad (el Cliente). Lume no se vende a consumidores.`,
        'Forman el contrato estas condiciones, el [encargo del tratamiento](/encargado-tratamiento) y lo que se confirme por escrito al contratar. Si algo se contradice, vale lo confirmado por escrito, salvo en protección de datos, donde manda el encargo.',
      ],
    },
    {
      title: 'El servicio',
      blocks: [
        'Lume es un programa de asistencia remota que se usa desde el navegador, con aplicaciones para Windows, macOS y Linux. Siempre hay una persona delante que acepta la sesión y cada permiso: no sirve para entrar en equipos sin nadie que responda.',
        'Para usar el ratón y el teclado de otro equipo hace falta la aplicación en ese equipo. Un móvil puede enseñar lo que ve su cámara, no su pantalla. Los sistemas admitidos están en la [página de descargas](/#descargas).',
        'El Proveedor puede mejorar y cambiar funciones. Si un cambio quita algo importante de lo contratado, avisa con 30 días y el Cliente puede dejar el servicio con la devolución de lo que no haya consumido.',
      ],
    },
    {
      title: 'La cuenta',
      blocks: [
        'Cada persona que da soporte tiene su propia cuenta. Se entra con un código o un enlace que llega al correo, sin contraseña, así que cuidar ese correo es cuidar la cuenta.',
        'El Cliente responde de lo que hagan las personas de su equipo con Lume y retira el acceso a quien deja de trabajar con él. Si cree que alguien ha entrado sin permiso, avisa cuanto antes.',
      ],
    },
    {
      title: 'Planes, precio y pago',
      blocks: [
        {
          type: 'table',
          head: ['Plan', 'Precio sin IVA', 'Qué incluye'],
          rows: plans.map(({ name, price, unit, includes }) => [
            name,
            `${price} ${unit}`,
            `${includes.join('. ')}.`,
          ]),
        },
        `Los planes de pago se contratan escribiendo a ${mail}. Antes de empezar, el Proveedor confirma por escrito el plan, el número de personas, el precio y la forma de pago. A partir de esa confirmación se emite la factura, con el IVA que corresponda.`,
        'Un cambio de precio se comunica con 30 días y se aplica en la renovación siguiente. Si el Cliente no lo acepta, puede dejar el servicio antes de esa fecha.',
      ],
    },
    {
      title: 'Duración y baja',
      blocks: [
        `El contrato es mensual o anual, según se acuerde, y se renueva por el mismo tiempo. El Cliente puede pedir la baja cuando quiera en ${mail}. Tiene efecto al terminar el periodo pagado, y hasta entonces todo sigue funcionando.`,
        'El plan Free se deja eliminando la cuenta en Ajustes, sin avisar a nadie.',
        'El Proveedor puede terminar el contrato con 60 días de aviso y la devolución de lo no consumido, o en el acto si el Cliente incumple el uso aceptable.',
      ],
    },
    {
      title: 'Marcharse con los datos',
      blocks: [
        'El Cliente puede cambiar a otro proveedor, o llevarse los datos a sus propios sistemas, en cualquier momento y sin coste, conforme al Reglamento (UE) 2023/2854.',
        {
          type: 'list',
          items: [
            'Basta con avisar. El plazo de aviso nunca pasa de 2 meses.',
            'El traspaso termina en 30 días naturales desde el final de ese plazo. Mientras dura, el servicio sigue con la misma seguridad y el Proveedor ayuda en lo que haga falta. El Cliente puede ampliar ese plazo una vez.',
            'Si técnicamente no fuera posible en 30 días, el Proveedor lo explica en 14 días laborables y propone otro plazo, de 7 meses como máximo.',
            'Después del traspaso, los datos siguen disponibles para descargarlos otros 30 días como mínimo. Luego se borran del todo.',
            'El contrato termina cuando el cambio se completa, o al final del aviso si el Cliente solo quiere que se borren sus datos.',
          ],
        },
        'Qué se puede llevar, en qué formato y cómo se hace está en [Cambiar de proveedor](/cambiar-de-proveedor).',
      ],
    },
    {
      title: 'Uso aceptable',
      blocks: [
        'Entrar en el equipo de otra persona es delicado. El Cliente se compromete a:',
        {
          type: 'ordered',
          items: [
            'Dar soporte solo a quien lo ha pedido o lo espera, y presentarse con su nombre y su empresa.',
            'Explicar qué va a hacer antes de pedir un permiso y respetar un «no».',
            'Guardar y borrar con cuidado las capturas y las grabaciones que haga, porque quedan en sus equipos.',
            'No usar Lume para engañar, vigilar a nadie sin que lo sepa, enviar programas dañinos ni ninguna otra cosa ilegal.',
            'No compartir una cuenta entre varias personas ni revender el servicio sin acuerdo por escrito.',
          ],
        },
        'Si se incumple, el Proveedor puede suspender la cuenta en el acto y terminar el contrato sin devolución. También colabora con la policía y los juzgados cuando la ley lo pide.',
      ],
    },
    {
      title: 'Disponibilidad y ayuda',
      blocks: [
        'El Proveedor trabaja con la diligencia de un profesional para que Lume esté siempre disponible, pero no garantiza un porcentaje, salvo acuerdo por escrito. Las paradas previstas se avisan y se hacen a horas de poco uso.',
        `La ayuda se da por correo, en ${mail}, de lunes a viernes en horario laboral, en español, inglés y portugués.`,
      ],
    },
    {
      title: 'Propiedad',
      blocks: [
        'El Cliente puede usar Lume mientras dure el contrato y para las personas contratadas. El programa y la marca siguen siendo del Proveedor.',
        'Los datos que el Cliente mete en Lume son suyos. El Proveedor los usa solo para prestar el servicio.',
      ],
    },
    {
      title: 'Responsabilidad',
      blocks: [
        'El Proveedor responde de los daños directos que cause por incumplir el contrato, hasta el importe que el Cliente haya pagado en los 12 meses anteriores. No responde de beneficios perdidos ni de daños indirectos.',
        'No responde de lo que un técnico haga en un equipo durante una sesión, que es cosa de quien lo hace.',
        'Estos límites no se aplican si hay mala fe, negligencia grave o daños a las personas, ni en lo que la ley no permita limitar.',
      ],
    },
    {
      title: 'Datos personales',
      blocks: [
        'Los datos de contacto y facturación del Cliente se tratan como explica [Privacidad](/privacidad). Los de las personas a las que atiende, según el [encargo del tratamiento](/encargado-tratamiento), que se acepta con estas condiciones.',
      ],
    },
    {
      title: 'Cambios',
      blocks: [
        'Los cambios importantes se avisan por correo con 30 días. Si el Cliente no los acepta, puede dejar el servicio antes de esa fecha con la devolución de lo no consumido.',
      ],
    },
    {
      title: 'Ley y reclamaciones',
      blocks: [
        `Se aplica la ley española. Las reclamaciones se envían a ${mail} y se contestan en un mes como máximo. Si no hay acuerdo, deciden los juzgados del domicilio del Proveedor.`,
      ],
    },
  ],
};
