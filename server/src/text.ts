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

// LSV encodes poetry line breaks as literal `||` in verse text.
const POETRY_BREAK = /\s*\|{2,}\s*/g
export const LINE_BREAK = '\n'

function replacePoetryBreaks(text: string, module: string | undefined, replacement: string): string {
  return module === 'LSV' ? text.replace(POETRY_BREAK, replacement) : text
}

function stripInline(input: string, module?: string, spaceBeforePunctuation = SPACE_BEFORE_PUNCTUATION): string {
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

export function parseVerseMarkup(raw: string, module?: string): ParsedVerse {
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
    return ` ${sent}${i}${sent} `
  }

  const wordTokens: { text: string; strongs: string[] }[] = []
  const takeWord = (attrs: string, inner: string): string => {
    const strongs = parseLemma(attrs)
    // Ordinary word markup stays encoded through the common decode pass.
    if (strongs.length === 0) return ` ${inner} `
    const innerText = stripInline(inner, module)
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
  // Emit a line break only between visible fragments. Split decoded prose after
  // identifying note/word tokens, so literal private-use characters cannot be
  // confused for a break or any other internal parser marker.
  let pendingBreak = false
  const pushVisible = (segment: VerseSegment): void => {
    if (pendingBreak) segments.push({ kind: 'text', text: LINE_BREAK })
    pendingBreak = false
    segments.push(segment)
  }
  const parts = s.split(new RegExp(`(${sent}\\d+${sent}|${wsent}\\d+${wsent})`))
  for (const part of parts) {
    const wm = part.match(wordToken)
    if (wm) {
      const w = wordTokens[Number(wm[1])]
      if (w && w.text) {
        pushVisible({ kind: 'word', text: w.text, strongs: w.strongs })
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
    const decoded = decodeEntities(part)
    const lines = module === 'LSV' ? decoded.split(POETRY_BREAK) : [decoded]
    for (let i = 0; i < lines.length; i++) {
      if (i > 0 && text) pendingBreak = true
      const t = tighten(lines[i].replace(/\s+/g, ' ')).trim()
      if (t) {
        pushVisible({ kind: 'text', text: t })
        text = append(t)
      }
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

type GenevaMarker = { label: string; start: number; end: number }
type GenevaExplanation = GenevaMarker & { startsWithCapital: boolean }
type GenevaMatch = {
  explanation: GenevaExplanation
  previous: GenevaMatch | undefined
  count: number
  capitalCount: number
}

const GENEVA_SENTENCE_END = /[.!?]["'”’)\]]*(?=\s|$)/g

function genevaReferences(quote: string): GenevaMarker[] {
  // Complete outer brace expressions are literal. An incomplete outer brace
  // can still contain a valid reference later in the quotation.
  const open: number[] = []
  const pairs: Array<[start: number, end: number]> = []
  for (const { 0: brace, index } of quote.matchAll(/[{}]/g)) {
    if (brace === '{') open.push(index)
    else if (open.length > 0) pairs.push([open.pop()!, index + 1])
  }

  const sentenceEnds = quote.matchAll(GENEVA_SENTENCE_END)
  let nextSentenceEnd = sentenceEnds.next()
  let sentence = 0
  let enclosingEnd = -1
  let previousReferenceEnd = -1
  const references: Array<GenevaMarker & { sentence: number }> = []
  const referenceSentences = new Map<string, Set<number>>()
  for (const [start, end] of pairs.sort((a, b) => a[0] - b[0])) {
    if (start < enclosingEnd) continue
    enclosingEnd = end
    // A closing brace can precede an adjacent reference, but only if it
    // belongs to a reference we already recognized, not a stray brace.
    if (quote[start - 1] === '{' || quote[end] === '}' ||
        (quote[start - 1] === '}' && previousReferenceEnd !== start)) continue
    const label = /^\{([a-z]|\d+)\}$/.exec(quote.slice(start, end))?.[1]
    if (!label) continue
    // An individually quoted token is literal notation, even if its label
    // also occurs as a genuine reference elsewhere in the quotation.
    const left = quote.slice(0, start).trimEnd().slice(-1)
    const right = quote.slice(end).trimStart()[0]
    if ((left === '“' && right === '”') || (left === '‘' && right === '’') ||
        (left === '"' && right === '"') || (left === "'" && right === "'")) continue
    previousReferenceEnd = end

    while (!nextSentenceEnd.done && nextSentenceEnd.value.index < start) {
      sentence++
      nextSentenceEnd = sentenceEnds.next()
    }
    references.push({ label, start, end, sentence })
    // Geneva puts references before the words they annotate. When the same
    // token stands alone in another sentence, preserve that occurrence as prose.
    if (/^(?:\{(?:[a-z]|\d+)\})*\s*[\p{L}\p{N}]/u.test(quote.slice(end))) {
      let sentences = referenceSentences.get(label)
      if (!sentences) referenceSentences.set(label, (sentences = new Set()))
      sentences.add(sentence)
    }
  }

  return references.filter(({ label, sentence }) => referenceSentences.get(label)?.has(sentence) ?? true)
}

function betterGenevaMatch(candidate: GenevaMatch, current: GenevaMatch | undefined): boolean {
  if (!current) return true
  if (candidate.count !== current.count) return candidate.count > current.count
  return candidate.capitalCount > current.capitalCount
}

function genevaExplanationLabels(
  references: GenevaMarker[], explanations: GenevaExplanation[], leading: GenevaExplanation | undefined
): GenevaMarker[] {
  const order = new Map<string, number>()
  for (const { label } of references) {
    if (!order.has(label)) order.set(label, order.size)
  }

  // Find the longest sequence of explanations in quotation order. A duplicate
  // can be literal prose, especially if the words after it continue a sentence.
  const matches: Array<GenevaMatch | undefined> = []
  const candidates = new Map<string, GenevaExplanation[]>()
  let best: GenevaMatch | undefined
  for (const explanation of explanations) {
    // A matching label immediately after the quotation break starts an
    // explanation even when the note text begins with a lowercase word.
    // Later occurrences of that label are prose, not alternative starts.
    if (explanation.label === leading?.label) continue
    const rank = order.get(explanation.label)
    if (rank === undefined) continue
    let sameLabel = candidates.get(explanation.label)
    if (!sameLabel) candidates.set(explanation.label, (sameLabel = []))
    sameLabel.push(explanation)

    let previous: GenevaMatch | undefined
    for (let i = 0; i < rank; i++) {
      const match = matches[i]
      if (match && betterGenevaMatch(match, previous)) previous = match
    }
    const match = {
      explanation,
      previous,
      count: (previous?.count ?? 0) + 1,
      capitalCount: (previous?.capitalCount ?? 0) + Number(explanation.startsWithCapital)
    }
    if (betterGenevaMatch(match, matches[rank])) matches[rank] = match
    if (betterGenevaMatch(match, best)) best = match
  }

  const paired = new Map<string, GenevaMarker>()
  if (leading) paired.set(leading.label, leading)
  for (let match = best; match; match = match.previous) {
    paired.set(match.explanation.label, match.explanation)
  }
  // Use reference order to resolve duplicates, while accepting a unique
  // explanation even when the module lists its notes out of order.
  for (const [label, occurrences] of candidates) {
    if (occurrences.length === 1) paired.set(label, occurrences[0])
  }
  return Array.from(paired.values()).sort((a, b) => a.start - b.start)
}

/** Parse commentary while keeping module-specific conventions out of Scripture text. */
export function parseCommentaryMarkup(raw: string, module: string): ParsedVerse {
  if (module.toLowerCase() !== 'geneva') return parseVerseMarkup(raw)

  // Keep offsets into the original ThML while hiding markup and structured notes.
  // A visible break separates the quotation from the explanations.
  const mask = (markup: string): string => ' '.repeat(markup.length)
  const breaks: Array<[start: number, end: number]> = []
  const visible = raw
    .replace(NOTE_DIV, mask)
    .replace(TITLE_DIV, mask)
    .replace(GBF_NOTE, mask)
    .replace(OSIS_NOTE_BLOCKS, mask)
    .replace(TAG, (tag, offset: number) => {
      if (!/^<br\b[^>]*>$/i.test(tag)) return mask(tag)
      breaks.push([offset, offset + tag.length])
      return '\n' + ' '.repeat(tag.length - 1)
    })
    .replace(/&(?:nbsp|#0*160|#x0*a0);/gi, mask)
    // Encoded quotes keep their width but read as quote characters.
    .replace(/&(?:quot|apos|ldquo|rdquo|lsquo|rsquo|#0*(?:34|39|8216|8217|8220|8221)|#x0*(?:22|27|2018|2019|201c|201d));/gi, (entity) => '"'.repeat(entity.length))
  if (breaks.length === 0) return parseVerseMarkup(raw)

  const explanations: GenevaExplanation[] = []
  for (const match of visible.matchAll(/(?:\n|[.!?]["'”’)\]]*(?=\s))\s*(\(([a-z]|\d+)\))(?=\s)/g)) {
    const [prefixAndMarker, marker, label] = match
    const end = match.index + prefixAndMarker.length
    const startsWithCapital = /^\s+["'“‘([]*\p{Lu}/u.test(visible.slice(end))
    explanations.push({ label, start: end - marker.length, end, startsWithCapital })
  }

  let markers: GenevaMarker[] = []
  let pairCount = 0
  for (const [quoteEnd, bodyStart] of breaks) {
    const references = genevaReferences(visible.slice(0, quoteEnd))
    const candidates = explanations.filter(({ start }) => start >= bodyStart)
    const first = candidates[0]
    const leading = first && !/\S/.test(visible.slice(bodyStart, first.start)) &&
      references.some(({ label }) => label === first.label) ? first : undefined
    const labels = genevaExplanationLabels(references, candidates, leading)
    // Once a break introduces a paired explanation, later breaks are part
    // of the note body, even if they offer more apparent reference pairs.
    // For entries with introductory prose, retain the pair-count fallback.
    if (!leading && labels.length <= pairCount) continue
    const paired = new Set(labels.map(({ label }) => label))
    markers = references.filter(({ label }) => paired.has(label)).concat(labels)
    pairCount = labels.length
    if (leading) break
  }

  let cleaned = ''
  let offset = 0
  for (let i = 0; i < markers.length; i++) {
    const { start } = markers[i]
    let { end } = markers[i]
    // Treat consecutive markers as one removed span so deleting them cannot
    // glue the surrounding words together.
    while (i + 1 < markers.length && markers[i + 1].start === end) end = markers[++i].end
    cleaned += raw.slice(offset, start)
    if (/[\p{L}\p{N}\p{M}]$/u.test(raw.slice(0, start)) &&
        /^[\p{L}\p{N}\p{M}]/u.test(raw.slice(end))) cleaned += ' '
    offset = end
  }
  return parseVerseMarkup(cleaned + raw.slice(offset))
}
