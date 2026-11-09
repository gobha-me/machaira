import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseVerseMarkup, stripMarkup } from '../src/text.js'
import { spacingCases } from './fixtures/verse-markup.js'

describe('numeric XML references in SWORD text', () => {
  for (const [encoded, expected] of [
    ['&#65;&#x41;&#X41;&#00065;&#x000041;', 'AAAAA'],
    ['&#128512;&#x1F600;', '😀😀'],
    ['&#55295;&#xE000;&#65535;&#65536;&#x10FFFF;', '\uD7FF\uE000\uFFFF\u{10000}\u{10FFFF}'],
    ['&#39;&apos;&quot;&amp;&lt;&gt;', '\'\'"&<>'],
    ['&#8220;Light&#8221;', '“Light”'],
    ['&#0;&#x0;&#55296;&#xDFFF;&#1114112;&#x110000;', '&#0;&#x0;&#55296;&#xDFFF;&#1114112;&#x110000;'],
    [`&#${'9'.repeat(400)};`, `&#${'9'.repeat(400)};`],
    [`&#x${'F'.repeat(400)};`, `&#x${'F'.repeat(400)};`],
    ['&#60;w&#62;Word&#60;/w&#62;', '<w>Word</w>'],
    ['&amp;#65; &#38;#x41;', '&#65; &#x41;']
  ]) {
    it(`preserves the scalar or visible invalid reference: ${encoded.slice(0, 72)}`, () => {
      assert.equal(stripMarkup(encoded), expected, 'search/compare text')
      const parsed = parseVerseMarkup(encoded)
      assert.equal(parsed.text, expected, 'reading text')
      assert.deepEqual(parsed.segments, [{ kind: 'text', text: expected }])
    })
  }

  it('decodes real Scripture without changing its words, punctuation or Strong’s keys', () => {
    const fixture = spacingCases.find(({ name }) => name === 'KJV John 1:1 Strong’s regression')!
    // Encode the actual fixture's text while leaving its OSIS attributes intact.
    const markup = fixture.markup.replace(/Word/g, '&#87;&#x6f;rd').replace(/God/g, '&#71;od')
    const parsed = parseVerseMarkup(markup)
    assert.equal(stripMarkup(markup), fixture.expected)
    assert.equal(parsed.text, fixture.expected)
    assert.deepEqual(parsed.segments.filter(({ kind }) => kind === 'word'), [
      { kind: 'word', text: 'Word', strongs: ['G3056'] },
      { kind: 'word', text: 'Word', strongs: ['G3056'] },
      { kind: 'word', text: 'God', strongs: ['G2316'] }
    ])
  })

  it('decodes note and cross-reference labels without leaking them into verse text', () => {
    const raw = 'In the beginning was the Word.' +
      '<div class="sword-markup sword-note">&#8220;Word&#8221; &#x1F600; &#xD800;</div>' +
      '<note type="crossReference"><reference osisRef="John.1.1">John &#49;:&#49;</reference></note>'
    const parsed = parseVerseMarkup(raw)
    assert.equal(stripMarkup(raw), 'In the beginning was the Word.')
    assert.equal(parsed.text, 'In the beginning was the Word.')
    assert.deepEqual(parsed.notes, [{ label: 'a', text: '“Word” 😀 &#xD800;' }])
    assert.deepEqual(parsed.segments, [
      { kind: 'text', text: 'In the beginning was the Word.' },
      { kind: 'note', label: 'a', text: '“Word” 😀 &#xD800;' }
    ])
    assert.deepEqual(parsed.crossReferences, ['John 1:1'])
    assert.deepEqual(parsed.crossReferenceTargets, [{ book: 'John', chapter: 1, verseStart: 1, verseEnd: 1 }])
  })

  it('keeps decoded angle brackets literal inside Strong’s words and notes', () => {
    const parsed = parseVerseMarkup('<w lemma="strong:G3056">&#60;Word&#62;</w>' +
      '<div class="sword-note">&#60;Word&#62;</div>')
    assert.equal(parsed.text, '<Word>')
    assert.deepEqual(parsed.segments, [
      { kind: 'word', text: '<Word>', strongs: ['G3056'] },
      { kind: 'note', label: 'a', text: '<Word>' }
    ])
    assert.deepEqual(parsed.notes, [{ label: 'a', text: '<Word>' }])
  })

  it('does not recursively decode nested references inside a tagged word or note', () => {
    const parsed = parseVerseMarkup('<w lemma="strong:G3056">&amp;#87;ord</w>' +
      '<div class="sword-note">&#38;#87;ord</div>')
    assert.equal(parsed.text, '&#87;ord')
    assert.deepEqual(parsed.notes, [{ label: 'a', text: '&#87;ord' }])
    assert.deepEqual(parsed.segments, [
      { kind: 'word', text: '&#87;ord', strongs: ['G3056'] },
      { kind: 'note', label: 'a', text: '&#87;ord' }
    ])
  })

  it('keeps decoded angle brackets literal in words without Strong’s metadata', () => {
    const raw = '<w>&#60;Word&#62;</w>'
    assert.equal(stripMarkup(raw), '<Word>')
    assert.equal(parseVerseMarkup(raw).text, '<Word>')
  })

  it('decodes nested references only once in words without Strong’s metadata', () => {
    const raw = '<w>&#38;#87;ord</w>'
    assert.equal(stripMarkup(raw), '&#87;ord')
    assert.equal(parseVerseMarkup(raw).text, '&#87;ord')
  })

  it('handles incomplete syntax without throwing away adjacent real Scripture', () => {
    const raw = '&# &#x &#65 &#x41 In the beginning was the Word.'
    assert.equal(stripMarkup(raw), raw)
    assert.equal(parseVerseMarkup(raw).text, raw)
  })
})
