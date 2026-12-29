import { type LegalDocument } from './document';

import { COMPANY, formattedAddress } from '@/lib/company';

/** Article 10 of the Spanish LSSI (Ley 34/2002) asks for these details, always within reach. */
export const avisoLegal: LegalDocument = {
  title: 'Aviso legal',
  intro: 'Quién está detrás de Lume y las reglas de uso de este sitio.',
  sections: [
    {
      title: 'Titular',
      blocks: [
        {
          type: 'table',
          head: ['Dato', 'Información'],
          rows: [
            ['Empresa', COMPANY.legalName],
            ['Nombre comercial', COMPANY.tradeName],
            ['NIF', COMPANY.taxId],
            ['Domicilio social', formattedAddress()],
            ['Correo electrónico', `[${COMPANY.email}](mailto:${COMPANY.email})`],
            ['Web de la empresa', `[prosolid3d.com](${COMPANY.website})`],
            ...(COMPANY.registry
              ? [
                  [
                    'Datos registrales',
                    `${COMPANY.registry.office}, tomo ${COMPANY.registry.volume}, folio ${COMPANY.registry.folio}, hoja ${COMPANY.registry.sheet}, inscripción ${COMPANY.registry.entry}.`,
                  ],
                ]
              : []),
          ],
        },
        'Este aviso se aplica a lumeapp.es, al panel de app.lumeapp.es y a las aplicaciones de Lume para ordenador. Contratar un plan de pago se rige además por las [Condiciones de contratación](/condiciones).',
      ],
    },
    {
      title: 'Qué es Lume',
      blocks: [
        'Lume es un programa de asistencia remota. Permite que un técnico vea la pantalla o la cámara de otra persona y, si esa persona lo autoriza, use su ratón y su teclado para resolver un problema.',
        'Entrar en este sitio y recibir ayuda no cuesta nada, aparte de la conexión a internet de cada cual.',
      ],
    },
    {
      title: 'Reglas de uso',
      blocks: [
        'No se puede usar Lume para:',
        {
          type: 'list',
          items: [
            'Entrar en un equipo sin que la persona que lo usa lo sepa y lo acepte.',
            'Engañar a nadie: hacerse pasar por otra persona o empresa, falsos soportes técnicos, extorsión o cualquier otro delito.',
            'Enviar programas dañinos.',
            'Saltarse las medidas de seguridad del servicio o sobrecargarlo a propósito. Quien quiera investigar su seguridad tiene las reglas en [Seguridad y abusos](/seguridad).',
          ],
        },
        'Podemos cerrar en el acto la cuenta de quien lo haga y colaborar con la policía y los juzgados cuando la ley lo pida. Si has visto un mal uso, [cuéntanoslo](/seguridad).',
      ],
    },
    {
      title: 'Propiedad intelectual',
      blocks: [
        `El programa, el diseño, los textos y la marca Lume son de ${COMPANY.legalName} o se usan con permiso de sus autores. No se pueden copiar, modificar ni distribuir sin autorización por escrito, salvo lo que la ley permite.`,
        'Lume incluye componentes de terceros con licencias libres. Cada uno conserva la suya, y la [lista completa](/licencias.txt) va también dentro de cada aplicación.',
      ],
    },
    {
      title: 'Responsabilidad',
      blocks: [
        'Ponemos los medios de un profesional para que Lume funcione, pero no podemos garantizar que nunca falle. No respondemos de:',
        {
          type: 'list',
          items: [
            'Cortes o fallos de la conexión, del equipo o del navegador de cada persona.',
            'Lo que un técnico haga en un equipo durante una sesión que se le ha permitido. Quien recibe la ayuda ve en todo momento lo que pasa y puede cortarla.',
            'El uso de un código o de un enlace que alguien haya compartido con quien no debía.',
            'El contenido de otras páginas a las que se enlaza desde aquí.',
          ],
        },
        'Nada de esto limita la responsabilidad que la ley no permite excluir.',
      ],
    },
    {
      title: 'Datos personales',
      blocks: [
        'Qué datos se tratan y para qué está en [Privacidad](/privacidad). Lo que se guarda en tu navegador, en [Cookies](/cookies).',
      ],
    },
    {
      title: 'Ley y juzgados',
      blocks: [
        'Se aplica la ley española. Los juzgados competentes son los del domicilio de la empresa, salvo que la ley fije otros, como el de la persona consumidora.',
      ],
    },
  ],
};
