import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { parseCommentaryMarkup, parseVerseMarkup } from '../src/text.js'

const fixture = readFileSync(new URL('./fixtures/geneva/john1-1.thml', import.meta.url), 'utf8')
// Only these six literal marker pairs occur in the real fixture.
const cleaned = ['1', 'a', 'b', 'c', 'd', 'e'].reduce(
  (text, label) => text.replaceAll(`{${label}}`, '').replaceAll(`(${label})`, ''), fixture
)

describe('Geneva cleanup preserves structured reading content', () => {
  const additions = [
    ['a Strong’s word', '<w lemma="strong:G3056">Word</w>'],
    ['a rendered explanatory footnote', '<div class="sword-markup sword-note">Keep this explanatory note.</div>'],
    ['an authored OSIS cross reference', '<note type="crossReference"><reference osisRef="John.1.2">John 1:2</reference></note>'],
    ['literal prose braces and parentheses', 'Literal {x + y}, {unfinished and (z) prose.']
  ]

  for (const [name, addition] of additions) {
    it(`removes the real fixture markers while preserving ${name}`, () => {
      assert.deepEqual(
        parseCommentaryMarkup(`${fixture} ${addition}`, 'Geneva'),
        parseVerseMarkup(`${cleaned} ${addition}`)
      )
    })
  }

  for (const label of ['0', '12', '001']) {
    it(`matches the complete numeric label ${label} without consuming neighboring labels`, () => {
      assert.deepEqual(
        parseCommentaryMarkup(`Word {${label}} {a}.<br /> (${label}) Explain. (aa) Keep. {12x} Keep.`, 'Geneva'),
        parseVerseMarkup('Word {a}.<br /> Explain. (aa) Keep. {12x} Keep.')
      )
    })
  }
})
