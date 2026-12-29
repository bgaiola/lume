import { type LegalDocument } from './document';

import { COMPANY } from '@/lib/company';

const mail = `[${COMPANY.supportEmail}](mailto:${COMPANY.supportEmail}?subject=${encodeURIComponent('Cambio de proveedor')})`;

/** Articles 23 to 31 of the EU Data Act, Regulation (EU) 2023/2854. */
export const cambiarDeProveedor: LegalDocument = {
  title: 'Cambiar de proveedor',
  intro:
    'Tus datos son tuyos. Aquí está qué te puedes llevar de Lume, en qué formato y cómo irte sin pagar nada por ello.',
  sections: [
    {
      title: 'Cómo se hace',
      blocks: [
        {
          type: 'ordered',
          items: [
            'Descarga los datos de la empresa: panel, Equipo, «Descargar los datos de la empresa». Lo puede hacer quien sea titular o administración, las veces que quiera.',
            'Comprueba que en el sitio nuevo está todo lo que necesitas.',
            `Escribe a ${mail} y dinos desde qué fecha quieres dejarlo. Si tienes el plan Free, puedes eliminar la cuenta directamente en Ajustes.`,
            'Si necesitas ayuda con el traspaso, te la damos. Mientras dura, todo sigue funcionando.',
          ],
        },
        'No cobramos por marcharte, ni por los datos, ni por la ayuda. Los plazos están en las [Condiciones de contratación](/condiciones).',
      ],
    },
    {
      title: 'Qué te llevas',
      blocks: [
        {
          type: 'table',
          head: ['Datos', 'Qué contiene'],
          rows: [
            [
              'Empresa y equipo',
              'Nombre de la empresa, personas, funciones e invitaciones pendientes.',
            ],
            [
              'Sesiones',
              'Código, fechas, quién atendió, a quién, tipo de equipo, resultado, resumen, notas, valoración y la referencia de tu programa.',
            ],
            ['Registro de cada sesión', 'Qué se pidió, qué se respondió y a qué hora.'],
            [
              'Claves de otros programas',
              'Nombre, fecha y último uso. La clave no, porque no la guardamos.',
            ],
          ],
        },
        'El archivo es JSON, un formato abierto que leen casi todos los programas. Las fechas van en hora universal, según la norma ISO 8601.',
        'Los mensajes, las capturas y las grabaciones no están en Lume: ya los tienes en los ordenadores de tu equipo. Lo único que no se entrega es lo que solo sirve por dentro, como los registros técnicos y las huellas de las claves.',
      ],
    },
    {
      title: 'Desde otro programa',
      blocks: [
        'La conexión con otros programas, incluida en el plan Team, permite leer las sesiones de tu empresa una a una, con su duración, su resultado y su valoración, sin coste añadido. El registro completo de cada sesión va en la descarga.',
      ],
    },
    {
      title: 'Dónde están los datos',
      blocks: [
        'Los servidores están en Alemania y se rigen por el Derecho alemán y el de la Unión Europea.',
        'Si una autoridad de fuera de la Unión nos pidiera datos no personales de una empresa cliente, solo los daríamos cuando un acuerdo internacional o la ley europea lo permitan, daríamos los mínimos y avisaríamos antes a la empresa, salvo que la ley lo prohíba. Para los datos personales se aplica lo que dice [Privacidad](/privacidad).',
      ],
    },
  ],
};
