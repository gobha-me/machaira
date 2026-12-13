// Design tokens transcribed from the Sword.dc.html prototype (applyVars()).

import type { ReaderPreferences } from '@machaira/scripture'

export type ThemeId = ReaderPreferences['theme']

/** Settings order and labels. Cream and soft blue are reading-comfort background tints. */
export const THEMES: readonly { id: ThemeId; label: string }[] = [
  { id: 'paper', label: 'Paper' },
  { id: 'cream', label: 'Cream' },
  { id: 'softBlue', label: 'Soft blue' },
  { id: 'ink', label: 'Ink' },
  { id: 'eink', label: 'E-ink' }
]

export interface Palette {
  paper: string
  card: string
  ink: string
  muted: string
  line: string
  soft: string
  gold: string
}

export const PALETTES: Record<ThemeId, Palette> = {
  paper: {
    paper: '#F6F2EA',
    card: '#FDFBF6',
    ink: '#231D14',
    muted: '#71675A',
    line: '#E5DDCE',
    soft: '#EFE8DB',
    gold: '#71581D'
  },
  ink: {
    paper: '#171310',
    card: '#201B16',
    ink: '#EAE2D6',
    muted: '#9A8F81',
    line: '#2F2820',
    soft: '#241E17',
    gold: '#C9A75A'
  },
  cream: {
    paper: '#F7EED3',
    card: '#FBF5E3',
    ink: '#2A2316',
    muted: '#6B604B',
    line: '#E6DABA',
    soft: '#F0E5C6',
    gold: '#6F561A'
  },
  softBlue: {
    paper: '#E4ECF4',
    card: '#F0F4F9',
    ink: '#1D2430',
    muted: '#56606E',
    line: '#CAD5E2',
    soft: '#D8E2ED',
    gold: '#6D5419'
  },
  eink: {
    paper: '#FFFFFF',
    card: '#FFFFFF',
    ink: '#000000',
    muted: '#000000',
    line: '#000000',
    soft: '#FFFFFF',
    gold: '#000000'
  }
}

// Accent swatches offered in Settings (prototype order).
export const ACCENTS = ['#8A3B34', '#3B5280', '#3E6B4F', '#7A5A2E'] as const
export const ACCENT_NAMES: Record<typeof ACCENTS[number], string> = {
  '#8A3B34': 'Terracotta',
  '#3B5280': 'Slate',
  '#3E6B4F': 'Green',
  '#7A5A2E': 'Ochre'
}

// Ink needs a lighter rendering of the same swatches for text, focus and filled
// actions. Keep the stored swatch identities unchanged (including for existing users).
const INK_ACCENTS: Readonly<Record<string, string>> = {
  '#8A3B34': '#C56E66',
  '#3B5280': '#6C87BB',
  '#3E6B4F': '#55946D',
  '#7A5A2E': '#AC7F41'
}

export function accentPaint(theme: ThemeId, accent: string): string {
  return theme === 'ink' ? INK_ACCENTS[accent.toUpperCase()] ?? accent : accent
}

// The prototype's dark-theme default accent when the user hasn't picked one.
export const DEFAULT_ACCENT_DARK = '#C77E6C'
export const DEFAULT_ACCENT_LIGHT = '#8A3B34'

export const TEXT_SCALE_MIN = 0.9
export const TEXT_SCALE_MAX = 1.4
export const TEXT_SCALE_STEP = 0.05

// Themes whose display redraws slowly (e-ink) and so reduce motion unless the member opts out.
const MOTION_REDUCING_THEMES: ReadonlySet<string> = new Set(['eink'])

export type ReduceMotion = 'system' | 'on' | 'off'

// Reduce motion choices offered in Settings → Appearance.
export const REDUCE_MOTION_OPTIONS: readonly { value: ReduceMotion; label: string }[] = [
  { value: 'system', label: 'Follow device' },
  { value: 'on', label: 'Always on' },
  { value: 'off', label: 'Always off' }
]

/** Resolve the Reduce motion preference: 'on'/'off' win; 'system' follows the theme, then the OS. */
export function motionReduced(setting: ReduceMotion, theme: string, osPrefersReduced: boolean): boolean {
  if (setting === 'on') return true
  if (setting === 'off') return false
  return MOTION_REDUCING_THEMES.has(theme) || osPrefersReduced
}

// Foreground used on accent-filled buttons in the prototype.
export const ON_ACCENT = '#FBF7EF'

/** Apply the palette + accent + text scale as CSS custom properties on an element. */
export function applyVars(
  el: HTMLElement,
  opts: { theme: ThemeId; accent: string; textScale: number }
): void {
  const p = PALETTES[opts.theme]
  el.style.setProperty('--paper', p.paper)
  el.style.setProperty('--card', p.card)
  el.style.setProperty('--ink', p.ink)
  el.style.setProperty('--muted', p.muted)
  el.style.setProperty('--line', p.line)
  el.style.setProperty('--soft', p.soft)
  el.style.setProperty('--gold', p.gold)
  el.dataset.theme = opts.theme
  const dark = opts.theme === 'ink'
  const monochrome = opts.theme === 'eink'
  el.style.setProperty('--accent', monochrome ? p.ink : accentPaint(opts.theme, opts.accent))
  el.style.setProperty('--on-accent', dark || monochrome ? p.paper : ON_ACCENT)
  el.style.setProperty('--vs', String(opts.textScale))
}
