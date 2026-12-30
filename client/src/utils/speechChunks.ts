export { MAX_SPEECH_CHARS, splitSpeechText } from '@machaira/scripture'

const wordSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'word' })
  : null
const graphemeSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null
const dictionaryScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const hanOnly = /^\p{Script=Han}+$/u

/** Infer a word for engines that report its position without its length. */
export function speechWordAt(text: string, start: number): { index: number; segment: string } | undefined {
  if (wordSegmenter) {
    const word = wordSegmenter.segment(text).containing(start)
    if (!word?.isWordLike) return undefined
    if (dictionaryScript.test(word.segment)) {
      const before = text.slice(0, word.index)
      const after = text.slice(word.index + word.segment.length)
      const hasAdjacentWordText = /[\p{L}\p{M}\p{N}]$/u.test(before) || /^[\p{L}\p{M}\p{N}]/u.test(after)
      // The dictionary can group an unbroken Han clause into a single word.
      if (word.index !== start || (hanOnly.test(word.segment) && !hasAdjacentWordText)) {
        return graphemeSegmenter?.segment(text).containing(start)
      }
    }
    return word
  }
  const segment = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/u.exec(text.slice(start))?.[0]
  if (!segment || dictionaryScript.test(segment)) return undefined
  return { index: start, segment }
}
