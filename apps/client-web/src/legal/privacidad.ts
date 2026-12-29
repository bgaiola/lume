import { type LegalDocument } from './document';
import { providers } from './providers';

import { COMPANY, formattedAddress } from '@/lib/company';

/**
 * Articles 13 and 14 of the GDPR. It says what the service does, nothing else:
 * the periods are those of `retention.service.ts` in the API, and whatever is
 * added to the database has to appear here first.
 */
export const privacidad: LegalDocument = {
  title: 'Privacidad',
  intro:
    'Qué datos trata Lume, para qué, cuánto tiempo y cómo pedir que los corrijamos, te los demos o los borremos.',
  sections: [
    {
      title: 'Quién decide sobre tus datos',
      blocks: [
        'Depende de para qué se usan:',
        {
          type: 'table',
          head: ['Datos', 'Quién es responsable', 'Qué papel tiene Lume'],
          rows: [
            [
              'La cuenta de quien da soporte, la contratación, los correos que nos envías y esta web',
              COMPANY.legalName,
              'Responsable del tratamiento.',
            ],
            [
              'El registro de cada sesión de ayuda: quién, cuándo, qué se permitió, notas y valoración',
              'La empresa o el profesional que te atiende',
              'Encargado: lo guardamos por cuenta suya, según el [encargo del tratamiento](/encargado-tratamiento).',
            ],
            [
              'Las capturas y las grabaciones',
              'La empresa o el profesional que te atiende',
              'Ninguno. Se guardan en el ordenador del técnico y nunca pasan por nuestros servidores.',
            ],
          ],
        },
        `${COMPANY.legalName} (${COMPANY.tradeName}), NIF ${COMPANY.taxId}, ${formattedAddress()}. Para cualquier asunto de datos personales: [${COMPANY.privacyEmail}](mailto:${COMPANY.privacyEmail}).`,
      ],
    },
    {
      title: 'Si alguien te ayuda con Lume',
      blocks: [
        'No necesitas cuenta y no te pedimos ni tu nombre ni tu correo. De cada sesión se guarda:',
        {
          type: 'list',
          items: [
            'El código, el inicio y el final.',
            'El nombre con el que el técnico te apuntó, si puso alguno.',
            'Tu tipo de equipo: sistema, navegador, tamaño de la pantalla, idioma y zona horaria.',
            'Lo que se te pidió y lo que respondiste: compartir, usar el ratón y el teclado, capturar, grabar, portapapeles, archivos y voz.',
            'Las notas que escribe el técnico y la valoración que quieras dar.',
          ],
        },
        'Lo que se ve en la pantalla o en la cámara, la voz, los mensajes y los archivos van cifrados de un equipo al otro. Si los dos equipos no pueden unirse directamente, pasan por un repetidor que solo mueve datos cifrados. Lume no los guarda.',
        'Si permites una captura o una grabación, el archivo se queda en el ordenador del técnico. Para pedir una copia o que se borre, habla con la empresa que te atendió.',
      ],
    },
    {
      title: 'Si das soporte con Lume',
      blocks: [
        {
          type: 'table',
          head: ['Para qué', 'Qué datos', 'Con qué base (RGPD)', 'Cuánto tiempo'],
          rows: [
            [
              'Tu cuenta',
              'Correo, nombre, empresa y función en el equipo.',
              'Contrato, art. 6.1.b.',
              'Hasta que la eliminas. Puedes hacerlo tú en Ajustes, en el acto.',
            ],
            [
              'Mantener tu cuenta abierta y proteger los accesos',
              'Navegador y sistema, primer y último uso de cada acceso.',
              'Contrato e interés legítimo en la seguridad, art. 6.1.b y f.',
              '12 meses.',
            ],
            [
              'La verificación en dos pasos, si la activas',
              'La clave que comparte tu teléfono, cifrada, y la huella de tus códigos de recuperación.',
              'Contrato, art. 6.1.b.',
              'Hasta que la desactivas.',
            ],
            [
              'Entrar e invitar',
              'Correo al que se envía el código, el enlace o la invitación.',
              'Contrato, art. 6.1.b.',
              'Hasta que se usa o caduca.',
            ],
            [
              'El historial de sesiones',
              'Lo que se cuenta en el apartado anterior.',
              'Por cuenta de tu empresa. Si trabajas por tu cuenta, el contrato.',
              '24 meses. Después se borra solo.',
            ],
            [
              'Cobrar y facturar los planes de pago',
              'Nombre o empresa, NIF, dirección y facturas.',
              'Obligación legal, art. 6.1.c.',
              '6 años, por el Código de Comercio.',
            ],
            [
              'Contestar a lo que nos escribes',
              'Tu correo y lo que cuentas en él.',
              'Interés legítimo en atenderte, art. 6.1.f.',
              '24 meses desde el último mensaje.',
            ],
          ],
        },
        'No hacemos perfiles, no tomamos decisiones automáticas sobre nadie y no vendemos datos.',
        'Si eliminas tu cuenta, las sesiones que diste por tu cuenta se borran. Las que diste para una empresa siguen en su historial sin tu nombre, porque son el registro de lo que sus clientes permitieron.',
      ],
    },
    {
      title: 'Al visitar estas páginas',
      blocks: [
        'No hay analítica ni publicidad. Nuestros registros técnicos anotan qué parte del servicio se usó y si hubo un error, sin tu dirección IP. Cloudflare y Render, que llevan el tráfico hasta aquí, sí reciben esa dirección para poder entregarte la página y frenar ataques.',
      ],
    },
    {
      title: 'Con quién trabajamos',
      blocks: [
        'Estas empresas tratan datos por cuenta nuestra, cada una con su contrato de encargo:',
        {
          type: 'table',
          head: ['Empresa', 'Qué hace', 'Dónde'],
          rows: providers.map(({ name, does, where }) => [name, does, where]),
        },
        'Los datos de cuentas y sesiones están en Alemania. Cuando una de estas empresas trata datos fuera del Espacio Económico Europeo, se aplican las garantías del capítulo V del RGPD: las cláusulas contractuales tipo de la Comisión Europea o una decisión de adecuación.',
        'También podemos tener que dar datos a un juzgado o a una administración cuando la ley obliga a ello.',
      ],
    },
    {
      title: 'Tus derechos',
      blocks: [
        'Puedes pedir una copia de tus datos, corregirlos, borrarlos, llevártelos en un archivo, oponerte a que los usemos o que dejemos de usarlos mientras se aclara una duda. Es gratis.',
        {
          type: 'list',
          items: [
            'Si tienes cuenta: descargar tus datos y eliminarla está en Ajustes, sin pedir permiso a nadie.',
            'Si te han ayudado con Lume: díselo a la empresa que te atendió. Si no sabes cuál fue, escríbenos con el código o la fecha de la sesión y se lo haremos llegar.',
            `Para todo lo demás: [${COMPANY.privacyEmail}](mailto:${COMPANY.privacyEmail}). Contestamos en un mes como máximo. Si escribes desde otro correo, te pediremos que confirmes quién eres.`,
          ],
        },
        'Si crees que no lo hemos hecho bien, puedes reclamar ante la [Agencia Española de Protección de Datos](https://www.aepd.es).',
      ],
    },
    {
      title: 'Cómo se protegen',
      blocks: [
        'Las medidas están en [Seguridad y abusos](/seguridad). Si hubiera un fallo que pusiera en riesgo tus derechos, te avisaríamos sin demora y lo notificaríamos a la Agencia en 72 horas.',
        'De la base de datos se hace una copia cifrada cada día, que se guarda 35 días. Lo que borras del servicio desaparece también de las copias al pasar ese tiempo.',
      ],
    },
    {
      title: 'Cambios',
      blocks: [
        'Si cambia algo importante, avisamos por correo a quien tiene cuenta antes de que empiece a aplicarse. La fecha de la última revisión está al principio.',
      ],
    },
  ],
};
