import { describe, expect, it } from 'vitest'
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
  it('displays the expected names for all 66 plan books in canonical order', () => {
    expect(CANON).toHaveLength(66)
    expect(CANON.map(({ code }) => [code, bookName(code)])).toEqual([
      ['Gen', 'Genesis'],
      ['Exod', 'Exodus'],
      ['Lev', 'Leviticus'],
      ['Num', 'Numbers'],
      ['Deut', 'Deuteronomy'],
      ['Josh', 'Joshua'],
      ['Judg', 'Judges'],
      ['Ruth', 'Ruth'],
      ['1Sam', '1 Samuel'],
      ['2Sam', '2 Samuel'],
      ['1Kgs', '1 Kings'],
      ['2Kgs', '2 Kings'],
      ['1Chr', '1 Chronicles'],
      ['2Chr', '2 Chronicles'],
      ['Ezra', 'Ezra'],
      ['Neh', 'Nehemiah'],
      ['Esth', 'Esther'],
      ['Job', 'Job'],
      ['Ps', 'Psalms'],
      ['Prov', 'Proverbs'],
      ['Eccl', 'Ecclesiastes'],
      ['Song', 'Song of Solomon'],
      ['Isa', 'Isaiah'],
      ['Jer', 'Jeremiah'],
      ['Lam', 'Lamentations'],
      ['Ezek', 'Ezekiel'],
      ['Dan', 'Daniel'],
      ['Hos', 'Hosea'],
      ['Joel', 'Joel'],
      ['Amos', 'Amos'],
      ['Obad', 'Obadiah'],
      ['Jonah', 'Jonah'],
      ['Mic', 'Micah'],
      ['Nah', 'Nahum'],
      ['Hab', 'Habakkuk'],
      ['Zeph', 'Zephaniah'],
      ['Hag', 'Haggai'],
      ['Zech', 'Zechariah'],
      ['Mal', 'Malachi'],
      ['Matt', 'Matthew'],
      ['Mark', 'Mark'],
      ['Luke', 'Luke'],
      ['John', 'John'],
      ['Acts', 'Acts'],
      ['Rom', 'Romans'],
      ['1Cor', '1 Corinthians'],
      ['2Cor', '2 Corinthians'],
      ['Gal', 'Galatians'],
      ['Eph', 'Ephesians'],
      ['Phil', 'Philippians'],
      ['Col', 'Colossians'],
      ['1Thess', '1 Thessalonians'],
      ['2Thess', '2 Thessalonians'],
      ['1Tim', '1 Timothy'],
      ['2Tim', '2 Timothy'],
      ['Titus', 'Titus'],
      ['Phlm', 'Philemon'],
      ['Heb', 'Hebrews'],
      ['Jas', 'James'],
      ['1Pet', '1 Peter'],
      ['2Pet', '2 Peter'],
      ['1John', '1 John'],
      ['2John', '2 John'],
      ['3John', '3 John'],
      ['Jude', 'Jude'],
      ['Rev', 'Revelation']
    ])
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
