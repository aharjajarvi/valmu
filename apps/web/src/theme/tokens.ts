// Colour tokens: the only place in the client where a colour value is written (spec § 6.2,
// T-009 C3). The Tailwind configuration turns them into CSS variables (`--color-<token>`) on
// `:root` (light) and `:root.dark` (dark), and into the Tailwind colour names below; Tailwind's
// own palette is switched off. Values follow the mockup (spec § 6.3).
// `apps/web/test/unit/theme.test.ts` checks the contrast of every text pair in both themes.

export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** Surface and text colours. Tailwind name = token name (`bg-canvas`, `text-muted`, `border-line`). */
export const BASE_TOKENS = {
  light: {
    canvas: '#F5F6F8',
    surface: '#FFFFFF',
    'surface-2': '#EEF0F3',
    line: '#D5DAE1',
    fg: '#14181F',
    muted: '#566070',
    danger: '#B42318',
    'danger-bg': '#FDECEA',
    ok: '#17663A',
    warn: '#8A5300',
    'warn-bg': '#FFF3DC',
    // T-028: the background of a matched range in a search result; text on it is `fg`, in bold.
    mark: '#FFE08A',
    backdrop: '#14181F99',
    // T-053 (`D-093`): the lighter background of the task editor dialog, so the list stays readable behind it.
    'backdrop-light': '#14181F40',
    // Code highlighting of the editor (T-015, spec § 6.2 "code highlighting"); text on canvas, surface and surface-2.
    'code-keyword': '#8A2BB0',
    'code-string': '#17663A',
    'code-number': '#9A4A00',
    'code-comment': '#566070',
    'code-title': '#1F56B8',
    // T-027: the diff of the History panel (spec § 6.2 "diff colours"): a removed or added line, and
    // the changed words inside it; text on them is `fg`.
    'diff-del-line': '#FDEDEB',
    'diff-del-word': '#F6C6C0',
    'diff-add-line': '#EAF7EE',
    'diff-add-word': '#BFE8CC',
  },
  dark: {
    canvas: '#0F1318',
    surface: '#171C23',
    'surface-2': '#1F2630',
    line: '#2E3744',
    fg: '#E8ECF1',
    muted: '#9AA6B5',
    danger: '#FF8A7A',
    'danger-bg': '#3A1E1B',
    ok: '#6FD39A',
    warn: '#F2B866',
    'warn-bg': '#33290F',
    mark: '#5C4A0E',
    backdrop: '#000000B3',
    'backdrop-light': '#00000073',
    'code-keyword': '#D7A6FF',
    'code-string': '#7EDC9E',
    'code-number': '#F2B866',
    'code-comment': '#9AA6B5',
    'code-title': '#86B7FF',
    'diff-del-line': '#2E1A19',
    'diff-del-word': '#6B2A24',
    'diff-add-line': '#16281D',
    'diff-add-word': '#1F5234',
  },
} as const satisfies Record<Theme, Record<string, string>>;

export type BaseToken = keyof (typeof BASE_TOKENS)['light'];

/**
 * Every text token with the backgrounds it is drawn on: each pair meets 4.5:1 in both built-in themes
 * (theme unit test) and in every custom theme (T-067, `customPalette` of custom.ts).
 */
export const TEXT_PAIRS: readonly (readonly [text: BaseToken, on: readonly BaseToken[]])[] = [
  ['fg', ['canvas', 'surface', 'surface-2']],
  ['muted', ['canvas', 'surface', 'surface-2']],
  ['danger', ['canvas', 'surface', 'surface-2', 'danger-bg']],
  ['warn', ['canvas', 'surface', 'surface-2', 'warn-bg']],
  ['ok', ['canvas', 'surface', 'surface-2']],
  ['fg', ['danger-bg', 'warn-bg']],
  // T-028: a matched range of a search result.
  ['fg', ['mark']],
  // T-027: the diff of the History panel.
  ['fg', ['diff-del-line', 'diff-del-word', 'diff-add-line', 'diff-add-word']],
  // T-015: code highlighting of the editor, on every surface a code block can sit on.
  ['code-keyword', ['canvas', 'surface', 'surface-2']],
  ['code-string', ['canvas', 'surface', 'surface-2']],
  ['code-number', ['canvas', 'surface', 'surface-2']],
  ['code-comment', ['canvas', 'surface', 'surface-2']],
  ['code-title', ['canvas', 'surface', 'surface-2']],
];

/**
 * Workspace accent (spec § 3.1, § 6.2; T-033). `accent` is used as text and as a fill;
 * `on-accent` is text on an accent fill. Their values are not fixed here: `src/theme/accent.ts`
 * derives a light and a dark variant from the workspace's own colour and sets them as these two
 * tokens. `FALLBACK_ACCENT` is used before a workspace is known; it equals `DEFAULT_ACCENT_COLOUR`
 * of `@valmu/schema` (checked by the theme unit test).
 */
export const ACCENT_TOKENS = ['accent', 'on-accent'] as const;
export const FALLBACK_ACCENT = '#3B6EA5';

/** Colours the accent picker offers; each meets 4.5:1 in the light theme as it is. */
export const ACCENT_SUGGESTIONS: readonly string[] = ['#3B6EA5', '#1D5FD6', '#A04A08', '#6D3FC4', '#17663A', '#B42318', '#0A6E7C', '#8A3B72'];

/** Every token name, for the Tailwind colour list and the end-to-end colour audit. */
export const TOKEN_NAMES: readonly string[] = [...Object.keys(BASE_TOKENS.light), ...ACCENT_TOKENS];

const cssVars = (tokens: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(tokens).map(([name, value]) => [`--color-${name}`, value]));

/**
 * CSS rules that define the variables; used by the Tailwind plugin in `tailwind.config.ts`.
 * `accent` holds the accent rules of `fallbackAccentCssRules()` (src/theme/accent.ts).
 */
export function themeCssRules(accent: Record<string, Record<string, string>> = {}): Record<string, Record<string, string>> {
  return {
    ':root': { ...cssVars(BASE_TOKENS.light), ...accent[':root'], 'color-scheme': 'light' },
    ':root.dark': { ...cssVars(BASE_TOKENS.dark), ...accent[':root.dark'], 'color-scheme': 'dark' },
  };
}
