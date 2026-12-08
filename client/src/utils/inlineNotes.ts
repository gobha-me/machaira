import { bookCode, type ScriptureTarget, type ChapterVerseMapping } from '@machaira/scripture'
import { parsePassageRef } from './passageRef'

export interface NotePassage {
  module: string
  book: string
  chapter: number
  verses: readonly number[]
}

function matches(target: ScriptureTarget, ref: ScriptureTarget): boolean {
  return target.book === ref.book && target.chapter === ref.chapter &&
    (ref.verseStart === null || (target.verseStart !== null && target.verseEnd !== null &&
      target.verseEnd >= ref.verseStart && target.verseStart <= (ref.verseEnd ?? ref.verseStart)))
}

// Unqualified legacy references retain their coordinate-only behavior. Qualified
// references in another translation need an explicit, supported correspondence.
function matchingVerses(value: string, passage: NotePassage, mappings: readonly ChapterVerseMapping[]): number[] {
  const parsed = parsePassageRef(value)
  if (!parsed) return []
  const book = bookCode(parsed.book)
  if (!book) return []
  const ref = { ...parsed, book }
  if (!ref.moduleName || ref.moduleName === passage.module) {
    return passage.verses.filter(verse => matches({ book: passage.book, chapter: passage.chapter, verseStart: verse, verseEnd: verse }, ref))
  }
  const mapping = mappings.find(row => row.module === ref.moduleName)
  return passage.verses.filter(verse => mapping?.verses.some(row => row.verse === verse && row.targets.some(target => matches(target, ref))))
}

// Chapter notes are placed once, after the last corresponding verse; verse
// ranges retain every corresponding marker.
export function inlineNoteVerses(refs: readonly string[], passage: NotePassage, mappings: readonly ChapterVerseMapping[]): number[] {
  const matched = new Set<number>()
  for (const ref of refs) {
    const verses = matchingVerses(ref, passage, mappings)
    if (parsePassageRef(ref)?.verseStart === null) {
      const last = verses.at(-1)
      if (last !== undefined) matched.add(last)
    } else {
      for (const verse of verses) matched.add(verse)
    }
  }
  return [...matched].sort((a, b) => a - b)
}

export function noteMatchesSelection(refs: readonly string[], passage: NotePassage, selected: readonly number[], mappings: readonly ChapterVerseMapping[]): boolean {
  return refs.some(ref => matchingVerses(ref, passage, mappings).some(verse => !selected.length || selected.includes(verse)))
}
