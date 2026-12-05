import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseVerseMarkup, stripMarkup } from '../src/text.ts'

const validCases = [
  ['decimal', '&#65;', 'A'],
  ['lowercase hexadecimal', '&#x41;', 'A'],
  ['uppercase hexadecimal', '&#X41;', 'A'],
  ['curly quotation marks', '&#8220;Light&#8221;', '“Light”'],
  ['astral characters and leading zeros', '&#00065;&#x01F600;&#0128512;', 'A😀😀'],
  ['numeric angle brackets', '&#60;Word&#x3E;', '<Word>'],
  ['numeric angle brackets in an ordinary word', '<w>&#60;Word&#62;</w>', '<Word>'],
  ['escaped numeric reference in an ordinary word', '<w>&#38;#87;ord</w>', '&#87;ord'],
  ['numeric ampersands before known entity names in an ordinary word',
    '<w>&#38;quot;Tag&#38;quot;</w>', '&quot;Tag&quot;'],
  ['numeric ampersand before an unknown entity name in an ordinary word',
    '<w>A&#38;copy;B</w>', 'A&copy;B'],
  ['mixed named and numeric references inside formatting',
    '<q><w>&#8220;<hi>Light</hi>&#x201D;</w></q> &amp; life', '“Light” & life'],
  ['private-use text in an ordinary word', '<w>&#057344;0&#xE000;</w>', '\uE0000\uE000'],
  ['private-use marker with a nonexistent index', '&#xE001;23&#57345;', '\uE00123\uE001']
] as const

const invalidReferences = [
  '&#xZZ;', '&#x;', '&#x41', '&#0;', '&#xD800;', '&#xDFFF;', '&#x110000;',
  '&#999999999999999999999999999999;', '&#1;', '&#11;', '&#xFFFE;', '&#xFFFF;'
]

const readers = [
  ['plain text', stripMarkup],
  ['reading text', (markup: string) => parseVerseMarkup(markup).text]
] as const

for (const [name, readText] of readers) {
  describe(`numeric XML references in ${name}`, () => {
    for (const [label, markup, expected] of validCases) {
      it(`decodes ${label}`, () => {
        assert.equal(readText(markup), expected)
      })
    }

    for (const reference of invalidReferences) {
      it(`preserves the literal reference ${reference}`, () => {
        const markup = `A${reference}B`
        assert.equal(readText(markup), markup)
      })
    }
  })
}

describe('numeric XML references in structured verse markup', () => {
  it('preserves existing nested named-entity decoding in ordinary words', () => {
    assert.equal(parseVerseMarkup('<w>&amp;quot;Tag&amp;quot;</w>').text, '"Tag"')
  })

  it('preserves the inline note segment inside an ordinary word', () => {
    const parsed = parseVerseMarkup('<w>Word<div class="sword-note">Footnote</div></w>')

    assert.equal(parsed.text, 'Word')
    assert.deepEqual(parsed.notes, [{ label: 'a', text: 'Footnote' }])
    assert.deepEqual(parsed.segments, [
      { kind: 'text', text: 'Word' },
      { kind: 'note', label: 'a', text: 'Footnote' }
    ])
  })

  it('keeps numeric private-use characters beside genuine notes and words as text', () => {
    const markup = '&#57344;0&#57344;<div class="sword-markup sword-note">note</div>' +
      '&#xE001;0&#xE001;<w lemma="strong:G3056">Word</w>&#xE000;9&#xE000;'
    const parsed = parseVerseMarkup(markup)

    assert.equal(parsed.text, '\uE0000\uE000 \uE0010\uE001 Word \uE0009\uE000')
    assert.deepEqual(parsed.notes, [{ label: 'a', text: 'note' }])
    assert.deepEqual(parsed.segments, [
      { kind: 'text', text: '\uE0000\uE000' },
      { kind: 'note', label: 'a', text: 'note' },
      { kind: 'text', text: '\uE0010\uE001' },
      { kind: 'word', text: 'Word', strongs: ['G3056'] },
      { kind: 'text', text: '\uE0009\uE000' }
    ])
  })

  it('keeps literal private-use marker shapes and preserves multiple genuine segments', () => {
    const before = '\uE0000\uE000 \uE0010\uE001 \uE000n0\uE000n'
    const after = '\uE0000:w1\uE0000:w'
    const parsed = parseVerseMarkup(
      `${before}<div class="sword-note">First</div><w lemma="strong:G3056">Word</w>` +
      `<div class="sword-note">Second</div><w lemma="strong:G2316">God</w>${after}`
    )

    assert.equal(parsed.text, `${before} Word God ${after}`)
    assert.deepEqual(parsed.notes, [{ label: 'a', text: 'First' }, { label: 'b', text: 'Second' }])
    assert.deepEqual(parsed.segments, [
      { kind: 'text', text: before },
      { kind: 'note', label: 'a', text: 'First' },
      { kind: 'word', text: 'Word', strongs: ['G3056'] },
      { kind: 'note', label: 'b', text: 'Second' },
      { kind: 'word', text: 'God', strongs: ['G2316'] },
      { kind: 'text', text: after }
    ])
  })

  it('decodes note and Strong’s word text and preserves cross-reference targets', () => {
    const markup = 'In the beginning was the ' +
      '<w lemma="strong:G3056">&#xE001;&#8220;Word&#8221;</w>' +
      '<div class="sword-markup sword-note">&#8220;Word&#8221; &#57344; &#60;term&#62; &#38;#87;</div>' +
      '<note type="crossReference"><reference>Isaiah 40&#58;3</reference></note>.'
    const parsed = parseVerseMarkup(markup)

    assert.equal(stripMarkup(markup), 'In the beginning was the \uE001“Word”.')
    assert.equal(parsed.text, 'In the beginning was the \uE001“Word”.')
    assert.deepEqual(parsed.notes, [{ label: 'a', text: '“Word” \uE000 <term> &#87;' }])
    assert.deepEqual(parsed.segments.filter((segment) => segment.kind === 'word'), [
      { kind: 'word', text: '\uE001“Word”', strongs: ['G3056'] }
    ])
    assert.deepEqual(parsed.crossReferences, ['Isaiah 40:3'])
    assert.deepEqual(parsed.crossReferenceTargets, [
      { book: 'Isa', chapter: 40, verseStart: 3, verseEnd: 3 }
    ])
  })
})
