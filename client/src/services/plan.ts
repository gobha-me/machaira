import { FLAT, PLAN_DAYS, TOTAL_CHAPTERS, bookName, type Reading } from '@machaira/scripture'
export {
  CANON, FLAT, PLAN_DAYS, TOTAL_CHAPTERS, bookName, chapterKey, isPlanChapter, isPlanChapterKey,
  type CanonBook, type Reading
} from '@machaira/scripture'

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
