/** Account-synced reader data. Timestamps are client Unix milliseconds; ties keep stored state. */
export interface ReadingCursor {
  moduleName: string
  book: string
  chapter: number
  updated_at: number
}

export const READER_LINE_HEIGHTS: readonly number[] = [1.5, 1.7, 1.85, 2, 2.2]
export const READER_LINE_WIDTHS: readonly number[] = [280, 360, 480, 620, 680, 760]
export const READER_TYPOGRAPHY_FIELDS = ['lineHeight', 'maxLineWidth', 'verseLayout', 'readerFont', 'dyslexiaPresetSnapshot', 'readingMode'] as const

export type ReadingMode = 'scroll' | 'pages'

export type ReaderFont = 'atkinson' | 'opendyslexic' | 'lexend'

export interface DyslexiaPresetSnapshot {
  theme: ReaderPreferences['theme']
  readerFont: ReaderFont | null
  extraSpacing: boolean
  lineHeight: number
}

/** Preserve themes chosen for dark or monochrome reading when applying the preset. */
export function dyslexiaPresetValues(theme: ReaderPreferences['theme']): DyslexiaPresetSnapshot {
  return { theme: theme === 'ink' || theme === 'eink' ? theme : 'cream', readerFont: 'atkinson', extraSpacing: true, lineHeight: 2 }
}

export interface ReaderPreferences {
  theme: 'paper' | 'ink' | 'cream' | 'softBlue' | 'eink'
  accent: string
  textScale: number
  extraSpacing: boolean
  lineHeight: number
  maxLineWidth: number
  verseLayout: 'paragraph' | 'verse-per-line'
  readingMode?: ReadingMode
  /** Null/absent uses the default scripture and UI font pairing. */
  readerFont?: ReaderFont | null
  /** Present and non-null only while the preset is active; null explicitly dismisses it. */
  dyslexiaPresetSnapshot?: DyslexiaPresetSnapshot | null
  followAlong: boolean
  browserVoiceURI?: string | null
  drawApocrypha: boolean
  alwaysCite: boolean
  showFootnotes: boolean
  showStrongs: boolean
  tapWordForTools: boolean
  studyPartnerOpen: boolean
  simpleMode: boolean
  defaultModuleName: string | null
  compareModuleNames: string[] | null
  commentaryModuleName: string | null
  /** 'system' follows the OS (and motion-reducing themes); 'on'/'off' always/never reduce motion. */
  reduceMotion: 'system' | 'on' | 'off'
}

export interface UserPreferences {
  preferences: Partial<ReaderPreferences>
  updated_at: number
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validTheme(value: unknown): boolean {
  return value === 'paper' || value === 'ink' || value === 'cream' || value === 'softBlue' || value === 'eink'
}

function validReaderFont(value: unknown): boolean {
  return value === null || value === 'atkinson' || value === 'opendyslexic' || value === 'lexend'
}

function validLineHeight(value: unknown): boolean {
  return typeof value === 'number' && READER_LINE_HEIGHTS.includes(value)
}

function validDyslexiaSnapshot(value: unknown): boolean {
  if (value === null) return true
  if (!record(value) || Object.keys(value).length !== 4) return false
  return ['theme', 'readerFont', 'extraSpacing', 'lineHeight'].every(key => Object.hasOwn(value, key))
    && validTheme(value.theme) && validReaderFont(value.readerFont)
    && typeof value.extraSpacing === 'boolean' && validLineHeight(value.lineHeight)
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function validModuleName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value)
}

export function parseReadingCursor(value: unknown): ReadingCursor | null {
  if (!record(value) || Object.keys(value).some((key) => !['moduleName', 'book', 'chapter', 'updated_at'].includes(key))) return null
  if (!validModuleName(value.moduleName) || typeof value.book !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(value.book) ||
      typeof value.chapter !== 'number' || !Number.isSafeInteger(value.chapter) || value.chapter < 1 ||
      !timestamp(value.updated_at)) return null
  return { moduleName: value.moduleName, book: value.book, chapter: value.chapter, updated_at: value.updated_at }
}

/** Unknown preference keys are deliberately dropped; known keys must have valid values. */
export function parsePreferences(value: unknown, includeTypography = true): Partial<ReaderPreferences> | null {
  if (!record(value)) return null
  const result: Record<string, unknown> = {}
  const validators: Record<keyof ReaderPreferences, (input: unknown) => boolean> = {
    theme: validTheme,
    accent: (input) => typeof input === 'string' && (input === '' || /^#[0-9a-fA-F]{6}$/.test(input)),
    textScale: (input) => typeof input === 'number' && Number.isFinite(input) && input >= 0.9 && input <= 1.4,
    extraSpacing: (input) => typeof input === 'boolean',
    lineHeight: validLineHeight,
    maxLineWidth: (input) => typeof input === 'number' && READER_LINE_WIDTHS.includes(input),
    verseLayout: (input) => input === 'paragraph' || input === 'verse-per-line',
    readingMode: (input) => input === 'scroll' || input === 'pages',
    readerFont: validReaderFont,
    dyslexiaPresetSnapshot: validDyslexiaSnapshot,
    followAlong: (input) => typeof input === 'boolean',
    browserVoiceURI: (input) => input === null ||
      (typeof input === 'string' && input.length > 0 && input.length <= 512 && input === input.trim()),
    drawApocrypha: (input) => typeof input === 'boolean',
    alwaysCite: (input) => typeof input === 'boolean',
    showFootnotes: (input) => typeof input === 'boolean',
    showStrongs: (input) => typeof input === 'boolean',
    tapWordForTools: (input) => typeof input === 'boolean',
    studyPartnerOpen: (input) => typeof input === 'boolean',
    simpleMode: (input) => typeof input === 'boolean',
    defaultModuleName: (input) => input === null || validModuleName(input),
    compareModuleNames: (input) => input === null || (Array.isArray(input) && input.length <= 128 && input.every(validModuleName)),
    commentaryModuleName: (input) => input === null || validModuleName(input),
    reduceMotion: (input) => input === 'system' || input === 'on' || input === 'off'
  }
  for (const [key, validate] of Object.entries(validators)) {
    if (!Object.hasOwn(value, key)) continue
    if (!includeTypography && READER_TYPOGRAPHY_FIELDS.some((field) => field === key)) continue
    if (!validate(value[key])) return null
    result[key] = value[key]
  }
  return result
}

export function parseUserPreferences(value: unknown, includeTypography = true): UserPreferences | null {
  if (!record(value) || Object.keys(value).some((key) => !['preferences', 'updated_at'].includes(key)) ||
      !timestamp(value.updated_at)) return null
  const preferences = parsePreferences(value.preferences, includeTypography)
  return preferences ? { preferences, updated_at: value.updated_at } : null
}
