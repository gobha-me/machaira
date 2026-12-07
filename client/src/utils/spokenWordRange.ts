/** Name of the CSS custom highlight used for the word being read aloud. */
export const SPOKEN_WORD_HIGHLIGHT = 'read-aloud-word'

export interface SpokenWordLocation {
  /** Verse text the engine is speaking (whitespace is normalized before matching). */
  verseText: string
  /** Start of the word within the whitespace-normalized verse text. */
  start: number
  /** The spoken word itself. */
  text: string
}

export interface SpokenWordFragment {
  before: string
  word: string
  after: string
}

interface HighlightRegistry {
  set(name: string, highlight: unknown): unknown
  delete(name: string): boolean
}

type HighlightConstructor = new (...ranges: Range[]) => unknown

function normalize(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

function occurrenceBefore(haystack: string, needle: string, end: number): number {
  let count = 0
  for (let at = haystack.indexOf(needle); at >= 0 && at < end; at = haystack.indexOf(needle, at + 1)) {
    count += 1
  }
  return count
}

/**
 * Locate the spoken word inside rendered verse text. Rendered prose can differ from the
 * engine text (footnote markers, segment joins), so the word is matched by its
 * occurrence count rather than a raw character offset.
 */
export function spokenWordOffsets(flat: string, word: SpokenWordLocation): { start: number; end: number } | null {
  const spoken = word.text.trim()
  if (!spoken) return null
  const occurrence = occurrenceBefore(normalize(word.verseText), spoken, word.start)

  // Map each normalized character back to its position in the rendered text.
  let normalized = ''
  const positions: number[] = []
  let pendingSpace = false
  for (let i = 0; i < flat.length; i += 1) {
    if (/\s/.test(flat[i]!)) {
      pendingSpace = normalized.length > 0
      continue
    }
    if (pendingSpace) {
      normalized += ' '
      positions.push(i)
      pendingSpace = false
    }
    normalized += flat[i]
    positions.push(i)
  }

  let at = normalized.indexOf(spoken)
  for (let seen = 0; at >= 0 && seen < occurrence; seen += 1) at = normalized.indexOf(spoken, at + 1)
  if (at < 0) return null
  return { start: positions[at]!, end: positions[at + spoken.length - 1]! + 1 }
}

export function spokenWordRange(root: Element, word: SpokenWordLocation): Range | null {
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */)
  const nodes: Text[] = []
  const starts: number[] = []
  let flat = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('[data-selection-ignore]')) continue
    const text = node as Text
    nodes.push(text)
    starts.push(flat.length)
    flat += text.data
  }
  const offsets = spokenWordOffsets(flat, word)
  if (!offsets) return null

  // A start lies before a node's last character; an end lies after its first.
  const locate = (flatIndex: number, isEnd: boolean): [Text, number] | null => {
    for (let n = 0; n < nodes.length; n += 1) {
      const offset = flatIndex - starts[n]!
      const length = nodes[n]!.data.length
      if (isEnd ? offset > 0 && offset <= length : offset >= 0 && offset < length) {
        return [nodes[n]!, offset]
      }
    }
    return null
  }
  const startPoint = locate(offsets.start, false)
  const endPoint = locate(offsets.end, true)
  if (!startPoint || !endPoint) return null
  const range = doc.createRange()
  range.setStart(startPoint[0], startPoint[1])
  range.setEnd(endPoint[0], endPoint[1])
  return range
}

/**
 * Use the CSS Custom Highlight API when available to paint without splitting text nodes.
 */
export function createSpokenWordPainter(): ((range: Range | null) => void) | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS
  const Highlight = (globalThis as { Highlight?: HighlightConstructor }).Highlight
  const registry = css?.highlights
  if (!registry || typeof Highlight !== 'function') return null
  return (range) => {
    if (range) registry.set(SPOKEN_WORD_HIGHLIGHT, new Highlight(range))
    else registry.delete(SPOKEN_WORD_HIGHLIGHT)
  }
}
