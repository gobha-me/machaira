import type { ReaderFont } from '@machaira/scripture'

export const READER_FONT_SAMPLE = 'Your word is a lamp to my feet, and a light for my path.'

export const READER_FONTS: readonly { value: ReaderFont | null; label: string }[] = [
  { value: null, label: 'Default' },
  { value: 'atkinson', label: 'Atkinson Hyperlegible' },
  { value: 'opendyslexic', label: 'OpenDyslexic' },
  { value: 'lexend', label: 'Lexend' }
]

const families: Record<ReaderFont, string> = {
  atkinson: "'Atkinson Hyperlegible', sans-serif",
  opendyslexic: "'OpenDyslexic', sans-serif",
  lexend: "'Lexend', sans-serif"
}

export function readerFontFamily(font: ReaderFont | null): string {
  return font ? families[font] : "'Newsreader', Georgia, serif"
}

// Root-level tokens also cover Teleported menus, drawers and inline editors.
// Remove overrides on default/account reset so initial and signed-out typography
// stays exactly as it was before member font selection.
export function applyReaderFont(root: HTMLElement, font: ReaderFont | null): void {
  if (!font) {
    for (const token of ['--font-ui', '--font-scripture', '--member-font']) root.style.removeProperty(token)
    delete root.dataset.readerFont
    return
  }
  const family = readerFontFamily(font)
  for (const token of ['--font-ui', '--font-scripture', '--member-font']) root.style.setProperty(token, family)
  root.dataset.readerFont = font
}
