import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { parseCommentaryMarkup, parseVerseMarkup } from '../src/text.js'

// Real Geneva 1.1 John 1:1, with only the paired reference/label tokens removed.
const raw = readFileSync(new URL('./fixtures/geneva/john1-1.thml', import.meta.url), 'utf8')
const expected = [
  'In the beginning was the Word, and the Word was with God, and the Word was God.',
  'The Son of God is of one and the selfsame eternity or everlastingness, and of one and the selfsame essence or nature with the Father.',
  'From the beginning, as the evangelist says in 1Jo 1:1; it is as though he said that the Word did not begin to have his being when God began to make all that was made: for the Word was even then when all things that were made began to be made, and therefore he was before the beginning of all things.',
  'Had his being.',
  'This word "the" points out to us a peculiar and choice thing above all others, and puts a difference between this "Word", which is the Son of God, and the laws of God, which are also called the word of God.',
  'This word "with" points out that there is a distinction of persons here.',
  'This word "Word" is the first in order in the sentence, and is the subject of the sentence, and this word "God" is the latter in order, and is the predicate of the sentence.'
].join(' ')

describe('independent Geneva commentary boundaries', () => {
  for (const module of ['Geneva', 'gEnEvA', 'GENEVA']) {
    it(`preserves the entire real quotation and every explanatory paragraph for ${module}`, () => {
      const parsed = parseCommentaryMarkup(raw, module)
      assert.equal(parsed.text, expected)
      assert.deepEqual(parsed.segments, [{ kind: 'text', text: expected }])
      assert.deepEqual(parsed.notes, [])
      assert.deepEqual(parsed.crossReferences, [])
      assert.deepEqual(parsed.crossReferenceTargets, [])
    })
  }

  for (const boundary of ['<br>', '<BR/>', '<Br />', '<br\t/>']) {
    it(`recognizes ${JSON.stringify(boundary)} as the quotation boundary`, () => {
      assert.equal(parseCommentaryMarkup(raw.replace('<br />', boundary), 'Geneva').text, expected)
    })
  }

  it('preserves the original markers in Bible text and other module IDs', () => {
    const bible = parseVerseMarkup(raw)
    assert.match(bible.text, /\{1\}/)
    assert.match(bible.text, /\(a\)/)
    for (const module of ['', 'GenevaBible', 'NotGeneva', 'Geneva ']) {
      assert.deepEqual(parseCommentaryMarkup(raw, module), bible, module)
    }
  })

  it('keeps an unpaired reference while still cleaning all the other pairs', () => {
    const parsed = parseCommentaryMarkup(raw.replace('(a) ', ''), 'Geneva')
    assert.equal(parsed.text, expected.replace('In the beginning', 'In the {a} beginning'))
  })

  it('keeps an unpaired note label while still cleaning all the other pairs', () => {
    const parsed = parseCommentaryMarkup(raw.replace('{a} ', ''), 'Geneva')
    assert.equal(parsed.text, expected.replace('From the beginning,', '(a) From the beginning,'))
  })

  for (const literal of ['{a', 'a}', '{a + b}', '{word}']) {
    it(`preserves the literal or malformed quotation token ${literal}`, () => {
      const parsed = parseCommentaryMarkup(raw.replace('{a}', literal), 'Geneva')
      assert.equal(parsed.text, expected
        .replace('In the beginning', `In the ${literal} beginning`)
        .replace('From the beginning,', '(a) From the beginning,'))
    })
  }

  it('does not infer note pairs without a quotation boundary', () => {
    const noBoundary = raw.replace('<br />', ' ')
    const parsed = parseCommentaryMarkup(noBoundary, 'Geneva')
    assert.match(parsed.text, /\{a\}/)
    assert.match(parsed.text, /\(a\)/)
    assert.deepEqual(parsed, parseVerseMarkup(noBoundary))
  })
})
