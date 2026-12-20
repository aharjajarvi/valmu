// Tailwind CSS 3 (Tailwind 4 installs `lightningcss`, MPL-2.0, outside the approved licences of
// D-022). Tailwind's own colour palette is replaced by the theme tokens, so a class such as
// `text-red-500` produces no CSS: every colour comes from `src/theme/tokens.ts` (T-009 C3).
import { fileURLToPath } from 'node:url';
import type { Config } from 'tailwindcss';
import plugin from 'tailwindcss/plugin';
import { fallbackAccentCssRules } from './src/theme/accent.ts';
import { TOKEN_NAMES, themeCssRules } from './src/theme/tokens.ts';

const root = fileURLToPath(new URL('.', import.meta.url));

const tokenColours = Object.fromEntries(TOKEN_NAMES.map((name) => [name, `var(--color-${name})`]));

export default {
  content: [`${root}index.html`, `${root}src/**/*.{ts,tsx}`],
  darkMode: 'class',
  theme: {
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      inherit: 'inherit',
      ...tokenColours,
    },
    extend: {
      borderColor: { DEFAULT: 'var(--color-line)' },
      fontFamily: {
        sans: ['system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif'],
        mono: ['ui-monospace', '"Cascadia Mono"', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [
    plugin(({ addBase }) => {
      addBase(themeCssRules(fallbackAccentCssRules()));
    }),
  ],
} satisfies Config;
