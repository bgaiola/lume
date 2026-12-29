/**
 * The companies that take part in the service. Privacy and the processing
 * agreement show the same list. A new one goes here before it gets any data,
 * and customers have to be told thirty days in advance.
 */
export const providers: readonly { name: string; does: string; where: string }[] = [
  {
    name: 'Hetzner Online GmbH',
    does: 'Servidores donde funcionan Lume y su base de datos.',
    where: 'Alemania.',
  },
  {
    name: 'Cloudflare, Inc.',
    does: 'Red por la que se llega al servicio, protección frente a ataques y repetidores para las sesiones que no pueden ir directas entre los dos equipos. Los repetidores reciben datos cifrados que no pueden abrir.',
    where: 'El centro de datos más cercano a cada persona. Empresa de Estados Unidos.',
  },
  {
    name: 'Resend, Inc.',
    does: 'Envío de los correos de acceso y de las invitaciones.',
    where: 'Irlanda y Estados Unidos.',
  },
  {
    name: 'Render Services, Inc.',
    does: 'Publicación de las páginas web. No recibe cuentas ni sesiones.',
    where: 'Estados Unidos y su red de distribución.',
  },
  {
    name: 'GitHub, Inc.',
    does: 'Descarga de las aplicaciones y custodia de la copia de seguridad diaria, que sale cifrada de nuestro servidor y que GitHub no puede abrir.',
    where: 'Estados Unidos.',
  },
];
