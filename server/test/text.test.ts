import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseVerseMarkup, stripMarkup } from '../src/text.ts'
import { lsvPoetryVerse, ordinaryWordEntityCases, spacingCases } from './fixtures/verse-markup.ts'
import { parseDisplayTargets, parseOsisTargets } from '../src/scripture-reference.ts'

describe('SWORD verse markup', () => {

  for (const { name, markup, expected } of spacingCases) {
    it(`preserves spacing: ${name}`, () => {
      assert.equal(stripMarkup(markup), expected, 'plain text')
      assert.equal(parseVerseMarkup(markup).text, expected, 'reading text')
    })
  }

  it('preserves LSV poetry lineation in segments and flattens it for plain text', () => {
    const { markup, lines } = lsvPoetryVerse
    const parsed = parseVerseMarkup(markup, 'LSV')

    assert.deepEqual(parsed.segments, [
      { kind: 'text', text: lines[0] },
      { kind: 'text', text: '\n' },
      { kind: 'text', text: lines[1] }
    ])
    assert.equal(parsed.text, lines.join(' '))
    assert.equal(stripMarkup(markup, 'LSV'), lines.join(' '))
  })

  it('collapses repeated poetry markers and keeps a tagged word at the start of a new line', () => {
    const { text, segments } = parseVerseMarkup('|| First line. || || <w lemma="strong:H4325">Water</w> ||', 'LSV')

    assert.equal(text, 'First line. Water')
    assert.deepEqual(segments, [
      { kind: 'text', text: 'First line.' },
      { kind: 'text', text: '\n' },
      { kind: 'word', text: 'Water', strongs: ['H4325'] }
    ])
  })

  it('preserves literal and encoded private-use text beside LSV line breaks and ignores pipes in other modules', () => {
    const markup = 'A \uE002 &#xE002; || B <w lemma="strong:H4325">Water</w>'
    const parsed = parseVerseMarkup(markup, 'LSV')
    assert.equal(parsed.text, 'A \uE002 \uE002 B Water')
    assert.deepEqual(parsed.segments, [
      { kind: 'text', text: 'A \uE002 \uE002' },
      { kind: 'text', text: '\n' },
      { kind: 'text', text: 'B' },
      { kind: 'word', text: 'Water', strongs: ['H4325'] }
    ])
    assert.equal(parseVerseMarkup(markup, 'KJV').text, 'A \uE002 \uE002 || B Water')
    assert.equal(stripMarkup(markup, 'KJV'), 'A \uE002 \uE002 || B Water')
  })

  it('detects actual rendered Strong’s attributes without treating all word wrappers as tagged', () => {
    // The native binding rewrites OSIS lemma= to class= (including KJV). Both carry
    // real module tokens; a bare <w>, an invalid token, or an empty word cannot enable lookup.
    for (const attribute of ['lemma', 'class']) {
      const parsed = parseVerseMarkup(
        `<w ${attribute}="strong:G3588 strong:G2316">God</w> ` +
        `<w ${attribute}="strong:invalid">so</w> <w>loved</w> ` +
        `<w ${attribute}="strong:G25"></w>`
      )
      assert.equal(parsed.text, 'God so loved')
      assert.deepEqual(parsed.segments.filter((segment) => segment.kind === 'word'), [
        { kind: 'word', text: 'God', strongs: ['G3588', 'G2316'] }
      ])
    }
  })

  for (const { name, markup, expected } of ordinaryWordEntityCases) {
    it(`preserves ordinary word text: ${name}`, () => {
      const parsed = parseVerseMarkup(markup)

      assert.equal(stripMarkup(markup), expected, 'plain text')
      assert.equal(parsed.text, expected, 'reading text')
      assert.deepEqual(parsed.segments, [{ kind: 'text', text: expected }], 'ordinary text segments')
    })
  }

  it('preserves escaped ordinary text alongside formatting, notes, and Strong’s words', () => {
    const markup = '(<w><hi><transChange type="added">said</transChange></hi> &lt;word&gt;</w>' +
      '<w lemma="strong:G3056">&lt;word&gt;</w>' +
      '<div class="sword-markup sword-note"><hi>Translator</hi> &amp; note.</div>' +
      '<w lemma="strong:invalid">&amp;lt;</w>), then.'
    const expected = '(said <word> <word> &lt;), then.'
    const note = { label: 'a', text: 'Translator & note.' }
    const parsed = parseVerseMarkup(markup)

    assert.equal(stripMarkup(markup), expected, 'plain text')
    assert.equal(parsed.text, expected, 'reading text')
    assert.deepEqual(parsed.notes, [note], 'extracted notes')
    assert.deepEqual(parsed.segments, [
      { kind: 'text', text: '(said <word>' },
      { kind: 'word', text: '<word>', strongs: ['G3056'] },
      { kind: 'note', ...note },
      { kind: 'text', text: '&lt;), then.' }
    ], 'verse segments in reading order')
  })

  it('keeps an inline note between escaped text in a rendered ordinary word', () => {
    const markup = '<w class="strong:invalid"><hi>&lt;word&gt;</hi>' +
      '<div class="sword-markup sword-note">See &amp;lt;.</div>&amp;lt;</w>, then.'
    const expected = '<word> &lt;, then.'
    const note = { label: 'a', text: 'See &lt;.' }
    const parsed = parseVerseMarkup(markup)

    assert.equal(stripMarkup(markup), expected, 'plain text')
    assert.equal(parsed.text, expected, 'reading text')
    assert.deepEqual(parsed.notes, [note], 'extracted notes')
    assert.deepEqual(parsed.segments, [
      { kind: 'text', text: '<word>' },
      { kind: 'note', ...note },
      { kind: 'text', text: '&lt;, then.' }
    ])
  })

  it('decodes entities once in a word with a rendered Strong’s class', () => {
    const markup = '<w class="strong:G3056"><hi>&lt;word&gt; &amp;lt;</hi></w>'
    const expected = '<word> &lt;'
    const parsed = parseVerseMarkup(markup)

    assert.equal(stripMarkup(markup), expected, 'plain text')
    assert.equal(parsed.text, expected, 'reading text')
    assert.deepEqual(parsed.segments, [{ kind: 'word', text: expected, strongs: ['G3056'] }])
  })

  it('separates cross-references from translator footnotes and verse text', () => {
    const parsed = parseVerseMarkup(
      'He said <div class="sword-markup sword-note">Translator note.</div> this ' +
        '<div class="sword-markup sword-note" type="crossReference">Isaiah 40:3</div> clearly.'
    )

    assert.equal(parsed.text, 'He said this clearly.')
    assert.deepEqual(parsed.notes, [{ label: 'a', text: 'Translator note.' }])
    assert.deepEqual(parsed.crossReferences, ['Isaiah 40:3'])
    assert.deepEqual(parsed.crossReferenceTargets, [{
      book: 'Isa', chapter: 40, verseStart: 3, verseEnd: 3
    }])
    assert.equal(parsed.segments.filter((segment) => segment.kind === 'note').length, 1)
  })

  it('recognizes raw OSIS cross-reference notes and cleans their inline markup', () => {
    const parsed = parseVerseMarkup(
      "Text <note n='x' type='crossReference'><reference>Psalm 91:11-12 &amp; 13</reference></note> end."
    )

    assert.equal(parsed.text, 'Text end.')
    assert.deepEqual(parsed.notes, [])
    assert.deepEqual(parsed.crossReferences, ['Psalm 91:11-12 & 13'])
    assert.deepEqual(parsed.crossReferenceTargets, [{
      book: 'Ps', chapter: 91, verseStart: 11, verseEnd: 12
    }])
  })

  it('keeps an unsupported range visible and links the following cross-reference correctly', () => {
    const parsed = parseVerseMarkup(
      'Text <note type="crossReference"><reference>John 3:1–4:2 John 1:1</reference></note> end.'
    )

    assert.deepEqual(parsed.crossReferences, ['John 3:1–4:2 John 1:1'])
    assert.deepEqual(parsed.crossReferenceTargets, [{
      book: 'John', chapter: 1, verseStart: 1, verseEnd: 1
    }])
  })

  it('keeps cross-reference notes out of plain-text consumers', () => {
    assert.equal(
      stripMarkup(
        'Text <div class="sword-markup sword-note" type="crossReference">Isaiah 7:14</div> end.'
      ),
      'Text end.'
    )
  })

  it('prefers structured OSIS targets and preserves same-chapter ranges', () => {
    const parsed = parseVerseMarkup(
      'Text <note type="crossReference"><reference osisRef="Isa.40.3-Isa.40.5">' +
      'the prophet</reference></note> end.'
    )
    assert.deepEqual(parsed.crossReferenceTargets, [{
      book: 'Isa', chapter: 40, verseStart: 3, verseEnd: 5
    }])
  })
})

describe('Scripture reference targets', () => {
  it('parses OSIS lists and rejects cross-chapter ranges', () => {
    assert.deepEqual(parseOsisTargets('Isa.40.3 Ps.91.11-Ps.91.12'), [
      { book: 'Isa', chapter: 40, verseStart: 3, verseEnd: 3 },
      { book: 'Ps', chapter: 91, verseStart: 11, verseEnd: 12 }
    ])
    assert.deepEqual(parseOsisTargets('John.3.16-John.4.2'), [])
  })

  it('only resolves explicit, unambiguous display references', () => {
    assert.deepEqual(parseDisplayTargets('See Isaiah 40:3-5; Psalm 91:11 & 13'), [
      { book: 'Isa', chapter: 40, verseStart: 3, verseEnd: 5 },
      { book: 'Ps', chapter: 91, verseStart: 11, verseEnd: 11 }
    ])
    assert.deepEqual(parseDisplayTargets('vv. 4-8 & 13'), [])
  })
})


describe('Strong’s attribute boundaries', () => {
  it('does not treat unrelated attributes or partial tokens as Strong’s keys', () => {
    for (const attrs of ['title="strong:G3056"', 'data-lemma="strong:G3056"',
      'class="strong:G3056suffix"', `title="A lemma='strong:G3056' > B"`]) {
      const markup = `<w ${attrs}>&lt;Word&gt;</w>`
      const parsed = parseVerseMarkup(markup)
      assert.deepEqual(parsed.segments, [{ kind: 'text', text: '<Word>' }])
      assert.equal(stripMarkup(markup), '<Word>')
    }
  })
  it('recognizes complete encoded-whitespace-separated keys after quoted attributes', () => {
    const markup = `<w title="A > B" lemma="strong:G3056&#x20;strong:H216">Word</w>`
    assert.deepEqual(parseVerseMarkup(markup).segments, [
      { kind: 'word', text: 'Word', strongs: ['G3056', 'H216'] }
    ])
    assert.equal(stripMarkup(markup), 'Word')
  })
})
