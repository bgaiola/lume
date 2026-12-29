import { type LegalDocument } from './document';
import { providers } from './providers';

import { COMPANY, formattedAddress } from '@/lib/company';

const mail = `[${COMPANY.privacyEmail}](mailto:${COMPANY.privacyEmail})`;

/** The contract that article 28.3 of the GDPR asks for. Accepted with the terms. */
export const encargadoTratamiento: LegalDocument = {
  title: 'Encargo del tratamiento',
  intro:
    'El acuerdo del artículo 28 del RGPD entre la empresa que da soporte con Lume y nosotros, que guardamos el registro de sus sesiones. Se acepta con las condiciones de contratación.',
  sections: [
    {
      title: 'Partes y objeto',
      blocks: [
        `El Cliente que da soporte con Lume es el Responsable. ${COMPANY.legalName}, con NIF ${COMPANY.taxId} y domicilio en ${formattedAddress()}, es el Encargado. Si el Cliente trabaja a su vez por cuenta de otra empresa, el Encargado actúa como subencargado.`,
        `Dura lo mismo que el servicio. Quien necesite un ejemplar firmado aparte puede pedirlo en ${mail}.`,
      ],
    },
    {
      title: 'Qué se trata',
      blocks: [
        {
          type: 'table',
          head: ['Asunto', 'Detalle'],
          rows: [
            [
              'Para qué',
              'Unir los dos equipos, y guardar el registro de las sesiones y las cuentas del equipo.',
            ],
            [
              'De quién',
              'Las personas que dan soporte y las que lo reciben.',
            ],
            [
              'Qué datos',
              'De quien da soporte: nombre, correo, función y accesos. De quien lo recibe: el nombre con el que se le apunta, su tipo de equipo, qué permitió y cuándo, su valoración y las notas que escriba el técnico.',
            ],
            [
              'Cuánto tiempo',
              '24 meses por sesión. Las cuentas, hasta que se eliminan. Los accesos, 12 meses.',
            ],
          ],
        },
        {
          type: 'note',
          text: 'El Encargado no guarda ni puede ver la pantalla, la voz, los mensajes ni los archivos de una sesión: van cifrados entre los dos equipos. Las capturas y las grabaciones quedan en el ordenador del técnico, y es el Responsable quien decide cuánto tiempo las conserva.',
        },
        'El Responsable no debe escribir en las notas datos de salud, contraseñas ni nada que no haga falta para resolver la incidencia.',
      ],
    },
    {
      title: 'Compromisos del Encargado',
      blocks: [
        {
          type: 'ordered',
          items: [
            'Tratar los datos solo para prestar el servicio y según las instrucciones del Responsable, que son este contrato y lo que haga en el panel. Si una instrucción le parece contraria a la ley, lo dice.',
            'No usarlos para nada propio ni darlos a nadie más que a los subencargados de este contrato, salvo que una ley obligue.',
            'Que quien pueda verlos esté comprometido por escrito a guardar secreto.',
            'Protegerlos con las medidas del artículo 32 del RGPD que se describen en [Seguridad y abusos](/seguridad), y mantenerlas al día.',
            'Ayudar al Responsable a contestar a quien ejerce sus derechos. Si alguien se lo pide directamente al Encargado, se lo pasa al Responsable.',
            'Ayudarle con las evaluaciones de impacto y las consultas a la autoridad.',
            'Avisarle de cualquier brecha de seguridad sin demora, y como máximo 48 horas después de conocerla, con lo que se sepa: qué ha pasado, a cuántas personas afecta, qué consecuencias puede tener y qué se ha hecho.',
            'Darle la información que necesite para demostrar que todo esto se cumple.',
          ],
        },
      ],
    },
    {
      title: 'Compromisos del Responsable',
      blocks: [
        {
          type: 'ordered',
          items: [
            'Tener una base legal para atender a esas personas e informarlas de cómo trata sus datos. Que alguien pulse «Permitir» en Lume es una medida de seguridad y de respeto, no sustituye a esa base legal.',
            'Pedir solo los permisos que hagan falta y no mirar ni anotar lo que no tenga que ver con la incidencia.',
            'Decidir cuánto tiempo guarda las capturas y las grabaciones, y borrarlas.',
            'Mantener al día quién forma parte de su equipo en Lume.',
          ],
        },
      ],
    },
    {
      title: 'Subencargados',
      blocks: [
        'El Responsable autoriza a estas empresas:',
        {
          type: 'table',
          head: ['Empresa', 'Qué hace', 'Dónde'],
          rows: providers.map(({ name, does, where }) => [name, does, where]),
        },
        'Si va a entrar otra, el Encargado avisa con 30 días. El Responsable puede oponerse con un motivo razonable y, si no hay arreglo, dejar el servicio con la devolución de lo no consumido.',
        'El Encargado les exige por contrato lo mismo que aquí promete, y responde por ellas.',
      ],
    },
    {
      title: 'Datos fuera de Europa',
      blocks: [
        'Las cuentas y las sesiones se guardan en Alemania. Cuando un subencargado trata datos fuera del Espacio Económico Europeo, se aplica una decisión de adecuación o las cláusulas contractuales tipo de la Comisión Europea.',
      ],
    },
    {
      title: 'Comprobaciones',
      blocks: [
        'El Responsable puede comprobar una vez al año que esto se cumple, avisando con 30 días: primero con un cuestionario y, si no basta, con una auditoría de alguien independiente obligado a guardar secreto. La paga el Responsable, salvo que aparezca un incumplimiento importante.',
      ],
    },
    {
      title: 'Al terminar',
      blocks: [
        'El Responsable puede llevarse sus datos antes de irse y durante los 30 días siguientes, como explica [Cambiar de proveedor](/cambiar-de-proveedor). Después, el Encargado los borra. De las copias de seguridad cifradas desaparecen en 35 días más.',
        'Solo se conserva lo que una ley obligue a conservar, como las facturas.',
      ],
    },
    {
      title: 'Responsabilidad',
      blocks: [
        'Cada parte responde de lo que incumpla, según el artículo 82 del RGPD. Los límites de las [Condiciones de contratación](/condiciones) valen también aquí en lo que la ley permita.',
      ],
    },
  ],
};
