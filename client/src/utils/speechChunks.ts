/** Keep each remote TTS request comfortably below the sidecar's long-request limit. */
export const MAX_SPEECH_CHARS = 500

const wordSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'word' })
  : null
const graphemeSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null
const dictionaryScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

/** Infer a word for engines that report its position without its length. */
export function speechWordAt(text: string, start: number): { index: number; segment: string } | undefined {
  if (wordSegmenter) {
    const word = wordSegmenter.segment(text).containing(start)
    if (!word?.isWordLike) return undefined
    if (dictionaryScript.test(word.segment)) {
      const before = text.slice(0, word.index)
      const after = text.slice(word.index + word.segment.length)
      const hasAdjacentWordText = /[\p{L}\p{M}\p{N}]$/u.test(before) || /^[\p{L}\p{M}\p{N}]/u.test(after)
      // A dictionary can group an entire unspaced clause. Use the boundary's
      // grapheme when the dictionary found no break or disagrees on the start.
      if (!hasAdjacentWordText || word.index !== start) {
        return graphemeSegmenter?.segment(text).containing(start)
      }
    }
    return word
  }
  const segment = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/u.exec(text.slice(start))?.[0]
  if (!segment || dictionaryScript.test(segment)) return undefined
  return { index: start, segment }
}

export function splitSpeechText(input: string): string[] {
  let remaining = input.trim().replace(/\s+/g, ' ')
  const chunks: string[] = []
  while (remaining.length > MAX_SPEECH_CHARS) {
    const window = remaining.slice(0, MAX_SPEECH_CHARS + 1)
    const sentences = [...window.matchAll(/[.!?]["'”’)]*\s+/g)]
    const sentence = sentences.at(-1)
    let end = sentence ? sentence.index + sentence[0].length : window.lastIndexOf(' ')
    if (end <= 0 || end > MAX_SPEECH_CHARS) end = MAX_SPEECH_CHARS
    // A hard cut in an unbroken word must not split a UTF-16 surrogate pair.
    if (/[\uD800-\uDBFF]/.test(remaining[end - 1]!) && /[\uDC00-\uDFFF]/.test(remaining[end]!)) end -= 1
    chunks.push(remaining.slice(0, end).trim())
    remaining = remaining.slice(end).trimStart()
  }
  if (remaining) chunks.push(remaining)
  return chunks
}
