import { bookName } from '@machaira/scripture'

export { bookName }

// "Bible in a year" schedule — factual canonical structure (book order + standard
// chapter counts for the 66-book Protestant canon, Genesis→Revelation). This is
// reference metadata, the same category as server/src/books.ts — not fabricated content.
// Book codes match the OSIS codes used everywhere else so reader.openRef() navigates.

export interface CanonBook {
  code: string
  chapters: number
}

export interface Reading {
  book: string
  chapter: number
}

export const CANON: CanonBook[] = [
  { code: 'Gen', chapters: 50 },
  { code: 'Exod', chapters: 40 },
  { code: 'Lev', chapters: 27 },
  { code: 'Num', chapters: 36 },
  { code: 'Deut', chapters: 34 },
  { code: 'Josh', chapters: 24 },
  { code: 'Judg', chapters: 21 },
  { code: 'Ruth', chapters: 4 },
  { code: '1Sam', chapters: 31 },
  { code: '2Sam', chapters: 24 },
  { code: '1Kgs', chapters: 22 },
  { code: '2Kgs', chapters: 25 },
  { code: '1Chr', chapters: 29 },
  { code: '2Chr', chapters: 36 },
  { code: 'Ezra', chapters: 10 },
  { code: 'Neh', chapters: 13 },
  { code: 'Esth', chapters: 10 },
  { code: 'Job', chapters: 42 },
  { code: 'Ps', chapters: 150 },
  { code: 'Prov', chapters: 31 },
  { code: 'Eccl', chapters: 12 },
  { code: 'Song', chapters: 8 },
  { code: 'Isa', chapters: 66 },
  { code: 'Jer', chapters: 52 },
  { code: 'Lam', chapters: 5 },
  { code: 'Ezek', chapters: 48 },
  { code: 'Dan', chapters: 12 },
  { code: 'Hos', chapters: 14 },
  { code: 'Joel', chapters: 3 },
  { code: 'Amos', chapters: 9 },
  { code: 'Obad', chapters: 1 },
  { code: 'Jonah', chapters: 4 },
  { code: 'Mic', chapters: 7 },
  { code: 'Nah', chapters: 3 },
  { code: 'Hab', chapters: 3 },
  { code: 'Zeph', chapters: 3 },
  { code: 'Hag', chapters: 2 },
  { code: 'Zech', chapters: 14 },
  { code: 'Mal', chapters: 4 },
  { code: 'Matt', chapters: 28 },
  { code: 'Mark', chapters: 16 },
  { code: 'Luke', chapters: 24 },
  { code: 'John', chapters: 21 },
  { code: 'Acts', chapters: 28 },
  { code: 'Rom', chapters: 16 },
  { code: '1Cor', chapters: 16 },
  { code: '2Cor', chapters: 13 },
  { code: 'Gal', chapters: 6 },
  { code: 'Eph', chapters: 6 },
  { code: 'Phil', chapters: 4 },
  { code: 'Col', chapters: 4 },
  { code: '1Thess', chapters: 5 },
  { code: '2Thess', chapters: 3 },
  { code: '1Tim', chapters: 6 },
  { code: '2Tim', chapters: 4 },
  { code: 'Titus', chapters: 3 },
  { code: 'Phlm', chapters: 1 },
  { code: 'Heb', chapters: 13 },
  { code: 'Jas', chapters: 5 },
  { code: '1Pet', chapters: 5 },
  { code: '2Pet', chapters: 3 },
  { code: '1John', chapters: 5 },
  { code: '2John', chapters: 1 },
  { code: '3John', chapters: 1 },
  { code: 'Jude', chapters: 1 },
  { code: 'Rev', chapters: 22 }
]

export const PLAN_DAYS = 365

// Every (book, chapter) pair in canonical order — 1189 entries.
export const FLAT: Reading[] = CANON.flatMap((b) =>
  Array.from({ length: b.chapters }, (_, i) => ({ book: b.code, chapter: i + 1 }))
)

export const TOTAL_CHAPTERS = FLAT.length

export function chapterKey(book: string, chapter: number): string {
  return `${book}/${chapter}`
}

const PLAN_CHAPTER_KEYS = new Set(FLAT.map((r) => chapterKey(r.book, r.chapter)))

export function isPlanChapterKey(key: string): boolean {
  return PLAN_CHAPTER_KEYS.has(key)
}

export function isPlanChapter(book: string, chapter: number): boolean {
  return PLAN_CHAPTER_KEYS.has(chapterKey(book, chapter))
}

// The contiguous run of chapters assigned to a given day (0-based), ~3–4 chapters each.
export function daySlice(day: number): Reading[] {
  const d = Math.max(0, Math.min(PLAN_DAYS - 1, day))
  const start = Math.floor((d * TOTAL_CHAPTERS) / PLAN_DAYS)
  const end = Math.floor(((d + 1) * TOTAL_CHAPTERS) / PLAN_DAYS)
  return FLAT.slice(start, end)
}

// Chapters through the end of the given day (0-based) — the "expected by now" count.
export function chaptersThroughDay(day: number): number {
  const d = Math.max(0, Math.min(PLAN_DAYS - 1, day))
  return Math.floor(((d + 1) * TOTAL_CHAPTERS) / PLAN_DAYS)
}

// Compact human label for a run of readings, e.g. "Genesis 1–4" or "Malachi 3–4 · Matthew 1".
export function rangeLabel(readings: Reading[]): string {
  if (readings.length === 0) return ''
  const groups: { book: string; from: number; to: number }[] = []
  for (const r of readings) {
    const last = groups[groups.length - 1]
    if (last && last.book === r.book) last.to = r.chapter
    else groups.push({ book: r.book, from: r.chapter, to: r.chapter })
  }
  return groups
    .map((g) => `${bookName(g.book)} ${g.from === g.to ? g.from : `${g.from}–${g.to}`}`)
    .join(' · ')
}
