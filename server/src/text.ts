import { parseCrossReferenceTargets, type ScriptureTarget } from './scripture-reference.js'

// SWORD verse content can carry inline markup and doubled whitespace. Two consumers:
//   • stripMarkup()      — plain text for search/compare (drops notes entirely).
//   • parseVerseMarkup() — reading view: pulls footnotes out into structured notes
//     and returns the verse split into text/note segments for inline markers.
//
// With markup enabled, node-sword-interface renders footnotes as
// `<div class="sword-markup sword-note">…</div>`, headings as `sword-section-title`,
// Strong's words as `<w>`, etc. A few modules also carry GBF `/f … /f*` note markers.

const TAG = /<(?:[^"'<>]|"[^"]*"|'[^']*')*>/g
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' '
}

// XML 1.0 `Char` production: tab, LF, CR, and the scalar ranges excluding
// other C0 controls, surrogates, U+FFFE and U+FFFF.
function isXmlChar(codePoint: number): boolean {
  return codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
    || (codePoint >= 0x20 && codePoint <= 0xd7ff)
    || (codePoint >= 0xe000 && codePoint <= 0xfffd)
    || (codePoint >= 0x10000 && codePoint <= 0x10ffff)
}

function decodeEntities(input: string): string {
  return input.replace(/&[a-z#0-9]+;/gi, (entity) => {
    if (entity[1] !== '#') return ENTITIES[entity] ?? ' '
    // Malformed or forbidden numeric references stay visible as literal text
    // instead of being dropped, blanked, or decoded to invalid characters.
    const numeric = /^&#(x[0-9a-f]+|[0-9]+);$/i.exec(entity)
    if (!numeric) return entity
    const digits = numeric[1]
    const codePoint = digits[0].toLowerCase() === 'x'
      ? Number.parseInt(digits.slice(1), 16)
      : Number(digits)
    if (!Number.isSafeInteger(codePoint) || !isXmlChar(codePoint)) return entity
    return String.fromCodePoint(codePoint)
  })
}

// Stripping tags leaves spaces before punctuation (e.g. `</w> ,`). Tighten those and
// spaces after opening brackets/quotes. Never joins two word characters, so it can't
// glue words the way SWORD's own strip filter does.
const SPACE_BEFORE_PUNCTUATION = /\s+([,.;!?)\]”’]|:)/g
// Spaces on both sides of a colon can mark a cross-chapter endpoint.
const SPACE_BEFORE_REFERENCE_PUNCTUATION = /\s+([,.;!?)\]”’]|:(?!\s+\d))/g

function tighten(input: string, spaceBeforePunctuation = SPACE_BEFORE_PUNCTUATION): string {
  return input.replace(spaceBeforePunctuation, '$1').replace(/([([“‘])\s+/g, '$1')
}

function stripInline(input: string, spaceBeforePunctuation = SPACE_BEFORE_PUNCTUATION): string {
  return tighten(decodeEntities(input.replace(TAG, ' ')).replace(/\s+/g, ' '), spaceBeforePunctuation).trim()
}

// Skip entire quoted attribute values when looking for an actual attribute, so
// a title containing class="sword-note" cannot masquerade as a note annotation.
const TAG_ATTRIBUTES = String.raw`(?:"[^"]*"|'[^']*'|[^'">])*?`

function renderedDiv(className: 'sword-note' | 'sword-section-title', crossReference = false): RegExp {
  const type = crossReference
    ? `(?=${TAG_ATTRIBUTES}\\stype\\s*=\\s*(?:"crossReference"|'crossReference'|crossReference(?=\\s|>)))`
    : ''
  // Class names are complete whitespace-separated tokens, never substrings of
  // another class. Both supported names above are fixed native-renderer tokens.
  const classes = `\\sclass\\s*=\\s*(?:"(?:[^"]*\\s)?${className}(?:\\s[^"]*)?"|` +
    `'(?:[^']*\\s)?${className}(?:\\s[^']*)?'|${className}(?=\\s|>))`
  return new RegExp(
    `<div\\b${type}${TAG_ATTRIBUTES}${classes}${TAG_ATTRIBUTES}>([\\s\\S]*?)<\\/div>`,
    'gi'
  )
}

// Rendered footnote/heading blocks (div form), legacy OSIS note forms, and GBF markers.
const NOTE_DIV = renderedDiv('sword-note')
const TITLE_DIV = renderedDiv('sword-section-title')
const GBF_NOTE = /\/f\b\s*\+?\s*([\s\S]*?)\/f\*/gi
const OSIS_NOTE_BLOCKS = /<(note|rf|scripRef|milestone)\b[^>]*>[\s\S]*?<\/\1>/gi
// Cross-reference notes are rendered as ordinary sword-note divs by the binding, with their
// semantic type preserved as an attribute. Some callers/fixtures can still expose raw OSIS
// <note> elements, so recognize both forms before the general note parser consumes them.
const CROSS_REF_DIV = renderedDiv('sword-note', true)
const CROSS_REF_OSIS =
  /<note\b(?=[^>]*\btype\s*=\s*["']crossReference["'])[^>]*>([\s\S]*?)<\/note>/gi

export function stripMarkup(input: string): string {
  return tighten(
    decodeEntities(
      input
        .replace(NOTE_DIV, ' ')
        .replace(TITLE_DIV, ' ')
        .replace(GBF_NOTE, ' ')
        .replace(OSIS_NOTE_BLOCKS, ' ')
        .replace(TAG, ' ')
    ).replace(/\s+/g, ' ')
  ).trim()
}

export interface VerseNote {
  label: string
  text: string
}

export type VerseSegment =
  | { kind: 'text'; text: string }
  | { kind: 'note'; label: string; text: string }
  | { kind: 'word'; text: string; strongs: string[] }

export interface ParsedVerse {
  text: string
  notes: VerseNote[]
  segments: VerseSegment[]
  crossReferences: string[]
  crossReferenceTargets: ScriptureTarget[]
}

// `<w>` carries per-word Strong's keys as `lemma="strong:G3056"` (a lemma may list
// several space-separated tokens). The native renderer also uses `class` for these
// tokens. Other attributes and partial tokens must not invent a lookup key.
const W_TAG = /<w(?=[\s>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/w>/gi
const W_ATTRIBUTE = /(?:^|\s)([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
// XML character references for tab, line feed, carriage return and space.
const XML_WHITESPACE_REFERENCE = /&#(?:0*(?:9|10|13|32)|x0*(?:9|[aAdD]|20));/g
const LEMMA = /^strong:([GH]\d+)$/i

function parseLemma(attrs: string): string[] {
  const out: string[] = []
  for (const attribute of attrs.matchAll(W_ATTRIBUTE)) {
    const name = attribute[1].toLowerCase()
    if (name !== 'lemma' && name !== 'class') continue
    const value = attribute[2] ?? attribute[3] ?? attribute[4]
    for (const token of value.replace(XML_WHITESPACE_REFERENCE, ' ').split(/\s+/)) {
      const match = token.match(LEMMA)
      if (match) out.push(match[1].toUpperCase())
    }
  }
  return out
}

function noteLabel(i: number): string {
  return String.fromCharCode(97 + (i % 26))
}

export function parseVerseMarkup(raw: string): ParsedVerse {
  // Literal private-use characters are valid content too. Choose a prefix absent
  // from the raw input, and recognize tokens before decoding text.
  let prefix = '\uE000'
  for (let i = 0; raw.includes(prefix); i++) prefix = `\uE000${i}:`
  const sent = `${prefix}n`
  const wsent = `${prefix}w`
  const noteToken = new RegExp(`^${sent}(\\d+)${sent}$`)
  const wordToken = new RegExp(`^${wsent}(\\d+)${wsent}$`)
  const crossReferences: string[] = []
  const crossReferenceTargets: ScriptureTarget[] = []
  const takeCrossReference = (markup: string, inner: string): string => {
    const text = stripInline(inner, SPACE_BEFORE_REFERENCE_PUNCTUATION)
    if (text) {
      crossReferences.push(tighten(text))
      crossReferenceTargets.push(...parseCrossReferenceTargets(markup, text))
    }
    return ' '
  }

  const noteTexts: string[] = []
  const take = (inner: string): string => {
    const i = noteTexts.length
    noteTexts.push(stripInline(inner))
    return ` ${sent}${i}${sent} `
  }

  const wordTokens: { text: string; strongs: string[] }[] = []
  const takeWord = (attrs: string, inner: string): string => {
    const strongs = parseLemma(attrs)
    // Ordinary word markup stays encoded through the common decode pass.
    if (strongs.length === 0) return ` ${inner} `
    const innerText = stripInline(inner)
    const j = wordTokens.length
    wordTokens.push({ text: innerText, strongs })
    return `${wsent}${j}${wsent}`
  }

  let s = raw.replace(CROSS_REF_DIV, (markup, inner: string) => takeCrossReference(markup, inner))
  s = s.replace(CROSS_REF_OSIS, (markup, inner: string) => takeCrossReference(markup, inner))
  s = s.replace(NOTE_DIV, (_m, inner: string) => take(inner))
  s = s.replace(TITLE_DIV, ' ')
  s = s.replace(GBF_NOTE, (_m, inner: string) => take(inner))
  s = s.replace(W_TAG, (_m, attrs: string, inner: string) => takeWord(attrs, inner))
  s = s.replace(TAG, ' ')
  const notes: VerseNote[] = noteTexts.map((text, i) => ({ label: noteLabel(i), text }))
  const segments: VerseSegment[] = []
  let text = ''
  const append = (t: string): string => (text ? `${text} ${t}` : t)
  const parts = s.split(new RegExp(`(${sent}\\d+${sent}|${wsent}\\d+${wsent})`))
  for (const part of parts) {
    const wm = part.match(wordToken)
    if (wm) {
      const w = wordTokens[Number(wm[1])]
      if (w && w.text) {
        segments.push({ kind: 'word', text: w.text, strongs: w.strongs })
        text = append(w.text)
      }
      continue
    }
    const nm = part.match(noteToken)
    if (nm) {
      const note = notes[Number(nm[1])]
      if (note) segments.push({ kind: 'note', label: note.label, text: note.text })
      continue
    }
    const t = tighten(decodeEntities(part).replace(/\s+/g, ' ')).trim()
    if (t) {
      segments.push({ kind: 'text', text: t })
      text = append(t)
    }
  }

  const seenTargets = new Set<string>()
  const targets = crossReferenceTargets.filter((target) => {
    const id = `${target.book}/${target.chapter}/${target.verseStart ?? ''}/${target.verseEnd ?? ''}`
    if (seenTargets.has(id)) return false
    seenTargets.add(id)
    return true
  })
  return {
    text: tighten(text).trim(), notes, segments, crossReferences,
    crossReferenceTargets: targets
  }
}
