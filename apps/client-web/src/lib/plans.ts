import { later } from '@lume/ui';

export interface Plan {
  name: string;
  price: string;
  unit: string;
  includes: readonly string[];
}

/** What is sold, the same on the front page and in the terms. Without VAT. */
export const plans: readonly Plan[] = [
  {
    name: 'Free',
    price: '0 €',
    unit: later('siempre'),
    includes: [
      later('Una persona'),
      later('5 sesiones al mes'),
      later('Pantalla, cámara, chat, voz y archivos'),
      later('Ratón y teclado con la aplicación'),
    ],
  },
  {
    name: 'Pro',
    price: '9 €',
    unit: later('por persona y mes'),
    includes: [
      later('Todo lo de Free'),
      later('Sesiones sin límite'),
      later('Capturas y grabación en vídeo'),
      later('Historial e informes'),
    ],
  },
  {
    name: 'Team',
    price: '19 €',
    unit: later('por persona y mes'),
    includes: [
      later('Todo lo de Pro'),
      later('Equipo con funciones e invitaciones'),
      later('Historial común de la empresa'),
      later('Conexión con otros programas'),
    ],
  },
];
