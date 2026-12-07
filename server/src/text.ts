import { parseCrossReferenceTargets, type ScriptureTarget } from './scripture-reference.js'

// SWORD verse content can carry inline markup and doubled whitespace. Two consumers:
//   • stripMarkup()      — plain text for search/compare (drops notes entirely).
//   • parseVerseMarkup() — reading view: pulls footnotes out into structured notes
//     and returns the verse split into text/note segments for inline markers.
//
// With markup enabled, node-sword-interface renders footnotes as
// `<div class="sword-markup sword-note">…</div>`, headings as `sword-section-title`,
// Strong's words as `<w>`, etc. A few modules also carry GBF `/f … /f*` note markers.

const TAG = /<[^>]*>/g
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' '
}

function decodeEntities(input: string): string {
  return input.replace(/&[a-z#0-9]+;/gi, (m) => ENTITIES[m] ?? ' ')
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

// LSV encodes poetry line breaks as literal `||` in verse text.
const POETRY_BREAK = /\s*\|{2,}\s*/g

function replacePoetryBreaks(text: string, module: string | undefined, replacement: string): string {
  return module === 'LSV' ? text.replace(POETRY_BREAK, replacement) : text
}

function stripInline(input: string, module: string | undefined, spaceBeforePunctuation = SPACE_BEFORE_PUNCTUATION): string {
  const text = decodeEntities(input.replace(TAG, ' '))
  return tighten(replacePoetryBreaks(text, module, ' ').replace(/\s+/g, ' '), spaceBeforePunctuation).trim()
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

export function stripMarkup(input: string, module?: string): string {
  const text = decodeEntities(
    input
      .replace(NOTE_DIV, ' ')
      .replace(TITLE_DIV, ' ')
      .replace(GBF_NOTE, ' ')
      .replace(OSIS_NOTE_BLOCKS, ' ')
      .replace(TAG, ' ')
  )
  return tighten(replacePoetryBreaks(text, module, ' ').replace(/\s+/g, ' ')).trim()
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

// Sentinels wrap a note (U+E000) or Strong's-tagged word (U+E001) index in the working
// string; both are private-use and never appear in scripture text, so they survive
// tag-stripping and can't collide.
const SENT = String.fromCharCode(0xe000)
const WSENT = String.fromCharCode(0xe001)
// U+E002 marks a poetry line break in the working string.
const BSENT = String.fromCharCode(0xe002)
/**
 * Text of the segment that stands for a poetry line break in `segments`. It is an ordinary
 * text segment so older clients still render it as whitespace; `text` keeps a single space.
 */
export const LINE_BREAK = '\n'
const NOTE_TOKEN = new RegExp(`^${SENT}(\\d+)${SENT}$`)
const WORD_TOKEN = new RegExp(`^${WSENT}(\\d+)${WSENT}$`)

// `<w>` carries per-word Strong's keys as `lemma="strong:G3056"` (a lemma may list
// several space-separated tokens). Only tagged modules (e.g. KJVA) emit these.
const W_TAG = /<w\b([^>]*)>([\s\S]*?)<\/w>/gi
const LEMMA = /strong:([GH]\d+)/gi

function parseLemma(attrs: string): string[] {
  const out: string[] = []
  LEMMA.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = LEMMA.exec(attrs)) !== null) out.push(m[1].toUpperCase())
  return out
}

function noteLabel(i: number): string {
  return String.fromCharCode(97 + (i % 26))
}

export function parseVerseMarkup(raw: string, module?: string): ParsedVerse {
  const crossReferences: string[] = []
  const crossReferenceTargets: ScriptureTarget[] = []
  const takeCrossReference = (markup: string, inner: string): string => {
    const text = stripInline(inner, module, SPACE_BEFORE_REFERENCE_PUNCTUATION)
    if (text) {
      crossReferences.push(tighten(text))
      crossReferenceTargets.push(...parseCrossReferenceTargets(markup, text))
    }
    return ' '
  }

  const noteTexts: string[] = []
  const take = (inner: string): string => {
    const i = noteTexts.length
    noteTexts.push(stripInline(inner, module))
    return ` ${SENT}${i}${SENT} `
  }

  const wordTokens: { text: string; strongs: string[] }[] = []
  const takeWord = (attrs: string, inner: string): string => {
    const innerText = stripInline(inner, module)
    const strongs = parseLemma(attrs)
    // No Strong's key → let it fall through as ordinary (non-tappable) text.
    if (strongs.length === 0) return ` ${innerText} `
    const j = wordTokens.length
    wordTokens.push({ text: innerText, strongs })
    return `${WSENT}${j}${WSENT}`
  }

  let s = raw.replace(CROSS_REF_DIV, (markup, inner: string) => takeCrossReference(markup, inner))
  s = s.replace(CROSS_REF_OSIS, (markup, inner: string) => takeCrossReference(markup, inner))
  s = s.replace(NOTE_DIV, (_m, inner: string) => take(inner))
  s = s.replace(TITLE_DIV, ' ')
  s = s.replace(GBF_NOTE, (_m, inner: string) => take(inner))
  s = s.replace(W_TAG, (_m, attrs: string, inner: string) => takeWord(attrs, inner))
  s = replacePoetryBreaks(decodeEntities(s.replace(TAG, ' ')), module, ` ${BSENT} `)
  s = tighten(s.replace(/\s+/g, ' ')).trim()

  const notes: VerseNote[] = noteTexts.map((text, i) => ({ label: noteLabel(i), text }))
  const segments: VerseSegment[] = []
  let text = ''
  const append = (t: string): string => (text ? `${text} ${t}` : t)
  // Only a break between two pieces of prose is lineation; leading, trailing and repeated
  // markers collapse away. The break is emitted right before the next visible segment.
  let pendingBreak = false
  const pushVisible = (segment: VerseSegment): void => {
    if (pendingBreak) segments.push({ kind: 'text', text: LINE_BREAK })
    pendingBreak = false
    segments.push(segment)
  }
  const parts = s.split(new RegExp(`(${SENT}\\d+${SENT}|${WSENT}\\d+${WSENT}|${BSENT})`))
  for (const part of parts) {
    if (part === BSENT) {
      if (text) pendingBreak = true
      continue
    }
    const wm = part.match(WORD_TOKEN)
    if (wm) {
      const w = wordTokens[Number(wm[1])]
      if (w && w.text) {
        pushVisible({ kind: 'word', text: w.text, strongs: w.strongs })
        text = append(w.text)
      }
      continue
    }
    const nm = part.match(NOTE_TOKEN)
    if (nm) {
      const note = notes[Number(nm[1])]
      if (note) segments.push({ kind: 'note', label: note.label, text: note.text })
      continue
    }
    const t = tighten(part.replace(/\s+/g, ' ')).trim()
    if (t) {
      pushVisible({ kind: 'text', text: t })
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
