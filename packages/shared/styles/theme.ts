const hsl = (name: string) => `hsl(var(--${name}) / <alpha-value>)`;

export default {
  colors: {
    background: hsl('background'),
    foreground: hsl('foreground'),
    border: hsl('border'),
    ring: hsl('ring'),
    card: { DEFAULT: hsl('card'), foreground: hsl('foreground') },
    muted: { DEFAULT: hsl('muted'), foreground: hsl('secondary') },
    accent: { DEFAULT: hsl('muted'), foreground: hsl('foreground') },
    primary: { DEFAULT: hsl('primary'), foreground: '#ffffff' },
    destructive: { DEFAULT: hsl('danger'), foreground: '#ffffff' },
    surface: { deep: hsl('background'), base: hsl('card'), elev: hsl('muted'), hover: '#e6ebe7' },
    line: { DEFAULT: hsl('border'), bright: '#89958f' },
    ink: { primary: hsl('foreground'), secondary: hsl('secondary'), tertiary: '#56635c' },
    lime: { DEFAULT: '#30662c', dim: '#507248' },
    danger: hsl('danger'),
    warm: '#854600',
  },
  fontFamily: {
    sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
    display: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
    mono: ['ui-monospace', 'SFMono-Regular', 'Consolas', 'monospace'],
  },
};
