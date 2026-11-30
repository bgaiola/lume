import animate from 'tailwindcss-animate';
import { type Config } from 'tailwindcss';

import theme from '../../packages/shared/styles/theme';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}', '../../packages/ui/src/**/*.tsx'],
  theme: { extend: theme },
  plugins: [animate],
} satisfies Config;
