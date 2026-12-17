import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  bookCode,
  citationCandidates,
  findDisplayReferenceCandidates,
  findDisplayReferences,
  parseCrossReferenceTargets,
  parseDisplayTargets,
  parseOsisTargets
} from '../src/index.ts'

describe('shared Scripture references', () => {
  it('ignores prose between citations and preserves known multi-word names and offsets', () => {
    const prose = 'Service 10:30, Ratio 3:1, Westminster Confession 1:6, Article 2:4, Monday 10:30, Verse 3:16, Lunch 12:30'
    const text = 'Book of Imaginary 1:2, ' + prose + ', Song of Solomon 2:1 and Hezekiah 1:1, Jasher 1:1, Enoch 2:3–5.'
    const matches = citationCandidates(text)
    assert.deepEqual(matches.map(m => [m.label, m.target?.book, 'reason' in m && m.reason]), [
      ['Book of Imaginary 1:2', undefined, 'invalid'],
      ['Song of Solomon 2:1', 'Song', false],
      ['Hezekiah 1:1', undefined, 'invalid'],
      ['Jasher 1:1', undefined, 'invalid'],
      ['Enoch 2:3–5', undefined, 'invalid']
    ])
    for (const { start, end, label } of matches) assert.equal(text.slice(start, end), label)
    assert.deepEqual(citationCandidates('Psalms 151:1')[0].target,
      { book: 'Ps', chapter: 151, verseStart: 1, verseEnd: 1 })
  })

  it('flags bare unknown names while ignoring times and document labels', () => {
    const text = 'Gideon 1:1, Worship 10:30, Mass 9:00, Sermon 11:00, Prayer 7:30, Vespers 6:00, Figure 2:1, Table 3:4, Barnabas 2:3.'
    assert.deepEqual(citationCandidates(text).map(match => [match.label, match.target]), [
      ['Gideon 1:1', null],
      ['Barnabas 2:3', null]
    ])
  })

  it('ignores short words, clock times, weekdays and other prose labels', () => {
    const text = [
      'At 10:30 we gather', 'By 5:00', 'On 7:30', 'Up 3:1',
      'Morning 6:30', 'Evening 7:00', 'Noon 12:00', 'Doors 6:30', 'Class 3:15',
      'Arrival 08:05', 'Departure 23:45', 'Mon 9:00', 'Sundays 10:30', 'Thurs 9:17',
      'Tuesdays 8:22', 'Odds 3:1', 'Score 2:1', 'Page 3:4'
    ].join(', ')
    assert.deepEqual(citationCandidates(text), [])
  })

  for (const label of [
    'Door 6:00', 'Classes 9:15', 'Supper 6:00', 'Afternoon 3:30', 'Sunday School 9:45',
    'Mornings 6:30', 'Evenings 7:00', 'Noons 12:00', 'Arrivals 08:05', 'Departures 23:45',
    'Suppers 6:00', 'Afternoons 3:30', 'Schools 9:45'
  ]) {
    it(`leaves the schedule label "${label}" as plain text`, () => {
      assert.deepEqual(citationCandidates(label), [])
    })
  }

  it('still resolves books and flags unsupported names next to a schedule', () => {
    const text = 'Door 6:00, Jn 3:16, Classes 9:15, Gideon 1:15, Sunday School 9:45, Song of Songs 2:1'
    const matches = citationCandidates(text)
    assert.deepEqual(matches.map(m => [m.label, m.target?.book, 'reason' in m && m.reason]), [
      ['Jn 3:16', 'John', false],
      ['Gideon 1:15', undefined, 'invalid'],
      ['Song of Songs 2:1', 'Song', false]
    ])
    for (const { start, end, label } of matches) assert.equal(text.slice(start, end), label)
  })

  it('flags bare unknown names even when chapter and verse resemble a time', () => {
    for (const label of [
      'Enoch 3:15', 'Hezekiah 1:45', 'Jasher 10:30', 'Jubilees 1:00', 'Jubilees 2:30',
      'Gideon 1:15', 'Gideon 2:30', 'Barnabas 3:45', 'Gideon 1:05', 'Gideon 12:00'
    ]) {
      assert.deepEqual(citationCandidates(label), [
        { start: 0, end: label.length, label, target: null, reason: 'invalid' }
      ], label)
    }
  })

  it('leaves lead-ins, instructions and plural prose labels untouched', () => {
    const text = [
      'See 3:16', 'Compare 2:4', 'Read 5:1', 'Step 1:2', 'Meeting 2:20',
      'Verses 1:2', 'Chapters 3:4', 'Pages 2:3', 'Articles 3:1', 'Sections 4:2',
      'Figures 1:2', 'Tables 3:4', 'Ratios 2:1', 'Services 9:20', 'Masses 8:40'
    ].join(', ')
    assert.deepEqual(citationCandidates(text), [])
  })

  it('preserves Unicode names and references with evidence beyond a clock time', () => {
    const text = 'Ézéchias 1:1, John 10:30, Book of Morning 6:30, Enoch 3:15–17, Jasher 24:45, Song of Songs 2:1'
    assert.deepEqual(citationCandidates(text).map(m => [m.label, m.target?.book, 'reason' in m && m.reason]), [
      ['Ézéchias 1:1', undefined, 'invalid'],
      ['John 10:30', 'John', false],
      ['Book of Morning 6:30', undefined, 'invalid'],
      ['Enoch 3:15–17', undefined, 'invalid'],
      ['Jasher 24:45', undefined, 'invalid'],
      ['Song of Songs 2:1', 'Song', false]
    ])
  })

  it('recognizes full names, aliases, numbered books, and same-chapter ranges', () => {
    assert.deepEqual(parseDisplayTargets('Genesis 1:1; Gen 1:1–3; 1 Cor 13:4-7'), [
      { book: 'Gen', chapter: 1, verseStart: 1, verseEnd: 1 },
      { book: 'Gen', chapter: 1, verseStart: 1, verseEnd: 3 },
      { book: '1Cor', chapter: 13, verseStart: 4, verseEnd: 7 }
    ])
    assert.equal(bookCode('1 Corinthians'), '1Cor')
    assert.equal(bookCode('1Cor'), '1Cor')
  })

  it('returns exact source spans without deduplicating rendered occurrences', () => {
    const source = 'See John 3:16, then John 3:16.'
    assert.deepEqual(findDisplayReferences(source).map(({ start, end, label }) => ({ start, end, label })), [
      { start: 4, end: 13, label: 'John 3:16' },
      { start: 20, end: 29, label: 'John 3:16' }
    ])
  })

  it('distinguishes unsupported and invalid spans only in candidates and resumes at the next valid reference', () => {
    const source = 'John 3:1–4:2; John 0:1; John 3:8-4; Gen 1:1'
    const valid = {
      start: 36, end: 43, label: 'Gen 1:1',
      target: { book: 'Gen', chapter: 1, verseStart: 1, verseEnd: 1 }
    }
    assert.deepEqual(findDisplayReferenceCandidates(source), [
      { start: 0, end: 12, label: 'John 3:1–4:2', target: null, reason: 'cross-chapter' },
      { start: 14, end: 22, label: 'John 0:1', target: null, reason: 'invalid' },
      { start: 24, end: 34, label: 'John 3:8-4', target: null, reason: 'invalid' },
      valid
    ])
    assert.deepEqual(findDisplayReferences(source), [valid])
  })

  it('validates both endpoints and supports a repeated chapter', () => {
    for (const label of ['John 0:1–4:2', 'John 3:0–4:2', 'John 3:1–4:0', 'John 4:2–3:1', 'John 3:8–3:4']) {
      assert.deepEqual(findDisplayReferenceCandidates(label), [
        { start: 0, end: label.length, label, target: null, reason: 'invalid' }
      ])
    }
    assert.deepEqual(parseDisplayTargets('John 3:1–3:4'), [
      { book: 'John', chapter: 3, verseStart: 1, verseEnd: 4 }
    ])
  })

  it('rejects ambiguous shorthand, embedded words, and invalid ranges', () => {
    assert.deepEqual(parseDisplayTargets('verse 4; vv. 4-8; notJohn 3:16; John 3:8-4'), [])
  })

  it('leaves unsupported cross-chapter display ranges unlinked', () => {
    for (const source of [
      'John 3:1–4:2',
      'John 3:1-4:2',
      'John 3:1 - 4 : 2',
      'See 1 Cor 12:31–13:4 for context.'
    ]) {
      assert.deepEqual(findDisplayReferences(source), [], source)
      assert.deepEqual(parseDisplayTargets(source), [], source)
    }
  })

  it('preserves both reference spans when a colon introduces a numbered book', () => {
    const source = 'John 3:1–4: 2 Corinthians 5:17'
    assert.deepEqual(findDisplayReferences(source), [
      {
        start: 0, end: 10, label: 'John 3:1–4',
        target: { book: 'John', chapter: 3, verseStart: 1, verseEnd: 4 }
      },
      {
        start: 12, end: 30, label: '2 Corinthians 5:17',
        target: { book: '2Cor', chapter: 5, verseStart: 17, verseEnd: 17 }
      }
    ])
  })

  it('preserves a same-chapter range before numbered explanatory text', () => {
    for (const source of ['John 3:1–4: 2 questions for discussion', 'John 3:1–4: 4th-century commentary']) {
      assert.deepEqual(findDisplayReferences(source), [{
        start: 0, end: 10, label: 'John 3:1–4',
        target: { book: 'John', chapter: 3, verseStart: 1, verseEnd: 4 }
      }], source)
    }
  })

  it('preserves the book and span of a reference following an unsupported range', () => {
    const source = 'John 3:1–4:2 John 1:1'
    const target = { book: 'John', chapter: 1, verseStart: 1, verseEnd: 1 }
    assert.deepEqual(findDisplayReferences(source), [{ start: 13, end: 21, label: 'John 1:1', target }])
  })

  it('uses the display label as a cross-reference fallback', () => {
    assert.deepEqual(parseCrossReferenceTargets('', 'John 3:1–4:2'), [])
    assert.deepEqual(parseCrossReferenceTargets('', 'John 3:1–4:2 John 1:1'), [
      { book: 'John', chapter: 1, verseStart: 1, verseEnd: 1 }
    ])
  })

  it('preserves chapter and single-verse references next to punctuation', () => {
    assert.deepEqual(parseDisplayTargets('Read Genesis 1. John 3:16: explanation'), [
      { book: 'Gen', chapter: 1, verseStart: null, verseEnd: null },
      { book: 'John', chapter: 3, verseStart: 16, verseEnd: 16 }
    ])
  })

  it('retains OSIS parsing and rejects cross-chapter ranges', () => {
    assert.deepEqual(parseOsisTargets('Isa.40.3 Ps.91.11-Ps.91.12'), [
      { book: 'Isa', chapter: 40, verseStart: 3, verseEnd: 3 },
      { book: 'Ps', chapter: 91, verseStart: 11, verseEnd: 12 }
    ])
    assert.deepEqual(parseOsisTargets('John.3.16-John.4.2'), [])
  })
})
