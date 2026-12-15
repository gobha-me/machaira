import { describe, expect, it } from 'vitest'
import { bookName as scriptureBookName } from '@machaira/scripture'
import {
  bookName, CANON, chaptersThroughDay, daySlice, FLAT, isPlanChapter, PLAN_DAYS, rangeLabel, TOTAL_CHAPTERS
} from './plan'

describe('Bible in a year', () => {
  it('assigns all 1189 chapters once in canonical order with no empty days', () => {
    expect(PLAN_DAYS).toBe(365)
    expect(TOTAL_CHAPTERS).toBe(1189)

    const days = Array.from({ length: PLAN_DAYS }, (_, day) => daySlice(day))
    for (const [day, readings] of days.entries()) {
      expect(readings.length, `day ${day}`).toBeGreaterThan(0)
    }
    const readings = days.flat()
    expect(readings).toEqual(FLAT)
    expect(new Set(readings.map(({ book, chapter }) => `${book}/${chapter}`)).size).toBe(1189)
  })

  it('counts chapters through the end of each day', () => {
    let total = 0
    for (let day = 0; day < PLAN_DAYS; day++) {
      total += daySlice(day).length
      expect(chaptersThroughDay(day), `day ${day}`).toBe(total)
    }
    expect(chaptersThroughDay(364)).toBe(1189)
  })

  it.each([[-1, 0], [365, 364]])('clamps day %i to day %i', (day, boundary) => {
    expect(daySlice(day)).toEqual(daySlice(boundary))
    expect(chaptersThroughDay(day)).toBe(chaptersThroughDay(boundary))
  })

  it('includes Genesis and excludes Tobit', () => {
    expect(isPlanChapter('Gen', 1)).toBe(true)
    expect(isPlanChapter('Tob', 1)).toBe(false)
  })
})

describe('bookName', () => {
  it('matches the shared names for all 66 plan books', () => {
    expect(CANON).toHaveLength(66)
    for (const { code } of CANON) {
      expect(bookName(code), code).toBe(scriptureBookName(code))
    }
  })

  it('recognizes shared books outside the plan', () => {
    expect(bookName('Tob')).toBe('Tobit')
  })

  it('returns unknown codes unchanged', () => {
    expect(bookName('UnknownBook')).toBe('UnknownBook')
  })
})

describe('rangeLabel', () => {
  it('returns an empty label for no readings', () => {
    expect(rangeLabel([])).toBe('')
  })

  it('labels a single chapter', () => {
    expect(rangeLabel([{ book: 'Gen', chapter: 1 }])).toBe('Genesis 1')
  })

  it('combines chapters within one book', () => {
    const readings = [1, 2, 3, 4].map(chapter => ({ book: 'Gen', chapter }))
    expect(rangeLabel(readings)).toBe('Genesis 1–4')
  })

  it('separates ranges at book boundaries', () => {
    expect(rangeLabel([
      { book: 'Mal', chapter: 3 },
      { book: 'Mal', chapter: 4 },
      { book: 'Matt', chapter: 1 }
    ])).toBe('Malachi 3–4 · Matthew 1')
  })
})
