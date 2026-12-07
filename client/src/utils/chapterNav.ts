import type { BookEntry } from '../services/api'

export interface ChapterLocation {
  book: string
  chapter: number
}

/**
 * The chapter before or after `book`/`chapter` in the module's own book order. Crosses book
 * boundaries (including deuterocanonical books when the module lists them) and skips books
 * that report no chapters. Returns null at either end of the module rather than wrapping.
 */
export function adjacentChapter(
  books: readonly BookEntry[],
  book: string | null,
  chapter: number,
  direction: -1 | 1
): ChapterLocation | null {
  const index = books.findIndex((entry) => entry.code === book)
  if (index < 0) return null
  const current = books[index]
  const target = chapter + direction
  if (target >= 1 && target <= current.chapters) return { book: current.code, chapter: target }
  for (let i = index + direction; i >= 0 && i < books.length; i += direction) {
    const candidate = books[i]
    if (!Number.isInteger(candidate.chapters) || candidate.chapters < 1) continue
    return { book: candidate.code, chapter: direction === 1 ? 1 : candidate.chapters }
  }
  return null
}
