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
    unit: 'siempre',
    includes: [
      'Una persona',
      '5 sesiones al mes',
      'Pantalla, cámara, chat, voz y archivos',
      'Ratón y teclado con la aplicación',
    ],
  },
  {
    name: 'Pro',
    price: '9 €',
    unit: 'por persona y mes',
    includes: [
      'Todo lo de Free',
      'Sesiones sin límite',
      'Capturas y grabación en vídeo',
      'Historial e informes',
    ],
  },
  {
    name: 'Team',
    price: '19 €',
    unit: 'por persona y mes',
    includes: [
      'Todo lo de Pro',
      'Equipo con funciones e invitaciones',
      'Historial común de la empresa',
      'Conexión con otros programas',
    ],
  },
];
