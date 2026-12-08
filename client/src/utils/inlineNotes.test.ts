import { describe, expect, it } from 'vitest'
import { inlineNoteVerses } from './inlineNotes'

const john = (verses: number[]) => ({ module: 'KJV', book: 'John', chapter: 1, verses })
const mapping = [{ module: 'WEB', verses: [{ verse: 2, targets: [{ book: 'John', chapter: 1, verseStart: 2, verseEnd: 2 }] }] }]

describe('inline note anchors', () => {
  it('ignores malformed, reversed, zero and unrelated references instead of placing them on a verse', () => {
    expect(inlineNoteVerses(['John 0:1', 'John 1:0', 'John 1:3–1', 'invalid', 'John 2:1', 'Mark 1:1'], john([1, 2]), mapping)).toEqual([])
  })
  it('deduplicates overlapping references with supported translation mapping and handles absent range ends', () => {
    expect(inlineNoteVerses(['John 1:1-3 · KJV', 'John 1:2 · WEB'], john([1, 2]), mapping)).toEqual([1, 2])
    expect(inlineNoteVerses(['John 1:3 · KJV'], john([1, 2]), mapping)).toEqual([])
  })
  it('places chapter notes last and tolerates empty chapters', () => {
    expect(inlineNoteVerses(['John 1 · KJV'], john([1, 2]), mapping)).toEqual([2])
    expect(inlineNoteVerses(['John 1', 'John 1:1–9'], john([]), mapping)).toEqual([])
  })
})
