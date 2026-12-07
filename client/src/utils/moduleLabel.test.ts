import { describe, expect, it } from 'vitest'
import { moduleAccessibleName, moduleFullName, moduleLabel, moduleShortCode } from './moduleLabel'

describe('module display labels', () => {
  it.each(['enggnv1599eb', 'Geneva1599'])('labels the opaque Geneva catalog ID %s', (name) => {
    expect(moduleLabel({ name, description: '', abbreviation: '' })).toBe('Geneva 1599')
  })

  it('keeps LSV recognizable even with a long catalog description', () => {
    expect(moduleLabel({ name: 'LSV', description: 'Literal Standard Version' })).toBe('LSV')
  })

  it('handles missing and blank metadata without inventing a translation name', () => {
    expect(moduleLabel({ name: 'engTranslation', description: 'Full name', abbreviation: ' Short ' })).toBe('Short')
    expect(moduleLabel({ name: 'engTranslation', description: ' Full name ', abbreviation: '  ' })).toBe('Full name')
    expect(moduleLabel({ name: 'engTranslation', description: '  ' })).toBe('engTranslation')
    expect(moduleLabel({ name: 'constructor', description: '' })).toBe('constructor')
  })
})

describe('translation short codes and names', () => {
  it.each([
    ['WEB', 'WEB'],
    ['KJV', 'KJV'],
    ['  KJV  ', 'KJV'],
    ['  NASB95  ', 'NASB95'],
    ['NASB95', 'NASB95'],
    ['LONGCODE', 'LONGCODE'],
    ['  WEB  ', 'WEB'],
    ['  NASB95extra  ', 'NASB95ex'],
  ])('uses at most eight characters of abbreviation %s', (abbreviation, code) => {
    const actual = moduleShortCode({ name: 'opaque', description: 'Full translation name', abbreviation })
    expect(actual).toBe(code)
    expect([...actual].length).toBeLessThanOrEqual(8)
  })

  it('falls back to the display alias or label for absent abbreviations', () => {
    expect(moduleShortCode({ name: 'enggnv1599eb', description: '', abbreviation: '' })).toBe('Geneva')
    expect(moduleShortCode({ name: 'opaque', description: '  Long translation name  ', abbreviation: '  ' })).toBe('LTN')
  })

  it('uses the Geneva display alias with no abbreviation for either catalog ID', () => {
    expect(moduleShortCode({ name: 'Geneva1599', description: '', abbreviation: '' })).toBe('Geneva')
  })

  it.each([
    ['International Standard Version', 'ISV'],
    ['American Standard', 'AS'],
    ['Revised Standard', 'RS'],
    ['New American Standard Bible 1995', 'NASB'],
    ['New American', 'NA'],
    ['Internationale', 'Internat'],
    ['The World of the English Bible 1995', 'WEB'],
    ['Édition 日本語', 'É日'],
  ])('uses significant-word initials or the first eight code points of a single word (%s)', (description, code) => {
    expect(moduleShortCode({ name: 'opaque', description, abbreviation: '' })).toBe(code)
  })

  it('resolves both Geneva codes and accessible names only with the installed list', () => {
    const first = { name: 'enggnv1599eb', description: '', abbreviation: '' }
    const second = { name: 'Geneva1560', description: 'Geneva 1560', abbreviation: '' }
    const installed = [first, second]
    expect(moduleShortCode(first)).toBe('Geneva')
    expect(moduleShortCode(second)).toBe('Geneva')
    expect(moduleShortCode(first, installed)).toBe('Gen1599')
    expect(moduleShortCode(second, installed)).toBe('Gen1560')
    expect(moduleAccessibleName(first, installed)).toBe('Gen1599, Geneva 1599')
    expect(moduleAccessibleName(second, installed)).toBe('Gen1560, Geneva 1560')
  })

  it('distinguishes multiword names by their initials when there are no digit runs', () => {
    const first = { name: 'first', description: 'Revised Standard', abbreviation: '' }
    const second = { name: 'second', description: 'Revised Version', abbreviation: '' }
    const installed = [first, second]
    expect(moduleShortCode(first, installed)).toBe('RS')
    expect(moduleShortCode(second, installed)).toBe('RV')
    expect(moduleAccessibleName(first, installed)).toBe('RS, Revised Standard')
    expect(moduleAccessibleName(second, installed)).toBe('RV, Revised Version')
  })

  it('keeps both base codes without throwing when a collision has no digit runs', () => {
    const first = { name: 'first', description: 'Revised Standard', abbreviation: '' }
    const second = { name: 'second', description: 'Revised Scriptures', abbreviation: '' }
    const installed = [first, second]
    expect(moduleShortCode(first, installed)).toBe('RS')
    expect(moduleShortCode(second, installed)).toBe('RS')
    expect(moduleAccessibleName(first, installed)).toBe('RS, Revised Standard')
    expect(moduleAccessibleName(second, installed)).toBe('RS, Revised Scriptures')
  })

  it('does not disambiguate Geneva Classic and Geneva 1599 because their bases differ', () => {
    const classic = { name: 'classic', description: 'Geneva Classic', abbreviation: '' }
    const dated = { name: 'enggnv1599eb', description: '', abbreviation: '' }
    const installed = [classic, dated]
    expect(moduleShortCode(classic, installed)).toBe('GC')
    expect(moduleShortCode(dated, installed)).toBe('Geneva')
    expect(moduleAccessibleName(classic, installed)).toBe('GC, Geneva Classic')
    expect(moduleAccessibleName(dated, installed)).toBe('Geneva, Geneva 1599')
  })

  it('disambiguates only the dated member in a mixed Geneva collision', () => {
    const dated = { name: 'Geneva1599', description: 'Geneva 1599', abbreviation: '' }
    const plain = { name: 'plain', description: 'Geneva', abbreviation: '' }
    const installed = [dated, plain]
    expect(moduleShortCode(dated, installed)).toBe('Gen1599')
    expect(moduleShortCode(plain, installed)).toBe('Geneva')
    expect(moduleAccessibleName(dated, installed)).toBe('Gen1599, Geneva 1599')
    expect(moduleAccessibleName(plain, installed)).toBe('Geneva')
  })

  it('caps a long digit run at eight code points in a collision', () => {
    const first = { name: 'first', description: 'Geneva 123456', abbreviation: '' }
    const second = { name: 'second', description: 'Geneva 1560', abbreviation: '' }
    const installed = [first, second]
    expect(moduleShortCode(first, installed)).toBe('Gen12345')
    expect(moduleShortCode(second, installed)).toBe('Gen1560')
    expect(moduleAccessibleName(first, installed)).toBe('Gen12345, Geneva 123456')
  })

  it('appends the first digit run to the entire NASB base when it fits', () => {
    const first = { name: 'first', description: 'New American Standard Bible 1995', abbreviation: '' }
    const second = { name: 'second', description: 'New American Standard Bible 2020', abbreviation: '' }
    const installed = [first, second]
    expect(moduleShortCode(first)).toBe('NASB')
    expect(moduleShortCode(second)).toBe('NASB')
    expect(moduleShortCode(first, installed)).toBe('NASB1995')
    expect(moduleShortCode(second, installed)).toBe('NASB2020')
    expect(moduleAccessibleName(first, installed)).toBe('NASB1995, New American Standard Bible 1995')
    expect(moduleAccessibleName(second, installed)).toBe('NASB2020, New American Standard Bible 2020')
  })

  it('uses digits from names to resolve abbreviation-sourced GEN bases', () => {
    const first = { name: 'first', description: 'Geneva 1599', abbreviation: 'GEN' }
    const second = { name: 'second', description: 'Geneva 1560', abbreviation: 'GEN' }
    const installed = [first, second]
    expect(moduleShortCode(first)).toBe('GEN')
    expect(moduleShortCode(second)).toBe('GEN')
    expect(moduleShortCode(first, installed)).toBe('GEN1599')
    expect(moduleShortCode(second, installed)).toBe('GEN1560')
    expect(moduleAccessibleName(first, installed)).toBe('GEN1599, Geneva 1599')
    expect(moduleAccessibleName(second, installed)).toBe('GEN1560, Geneva 1560')
  })

  it('keeps abbreviation-sourced GEN bases when the first digit run still collides', () => {
    const first = { name: 'first', description: 'Geneva 1599 Edition 1', abbreviation: 'GEN' }
    const second = { name: 'second', description: 'Geneva 1599 Edition 2', abbreviation: 'GEN' }
    const installed = [first, second]
    expect(moduleShortCode(first, installed)).toBe('GEN')
    expect(moduleShortCode(second, installed)).toBe('GEN')
    expect(moduleAccessibleName(first, installed)).toBe('GEN, Geneva 1599 Edition 1')
    expect(moduleAccessibleName(second, installed)).toBe('GEN, Geneva 1599 Edition 2')
  })

  it('detects collisions case-insensitively, including digits sourced from abbreviations', () => {
    const first = { name: 'first', description: 'Geneva', abbreviation: 'GEN 1599 Edition' }
    const second = { name: 'second', description: 'Geneva', abbreviation: 'gen 1560 edition' }
    const installed = [first, second]
    expect(moduleShortCode(first)).toBe('GE')
    expect(moduleShortCode(second)).toBe('GE')
    expect(moduleShortCode(first, installed)).toBe('GE1599')
    expect(moduleShortCode(second, installed)).toBe('GE1560')

    const upper = { name: 'upper', description: 'Geneva 1599', abbreviation: 'GEN' }
    const lower = { name: 'lower', description: 'Geneva 1560', abbreviation: 'gen' }
    expect(moduleShortCode(upper, [upper, lower])).toBe('GEN1599')
    expect(moduleShortCode(lower, [upper, lower])).toBe('gen1560')
  })

  it('handles empty input without throwing, with or without installed modules', () => {
    const empty = { name: '', description: '', abbreviation: '' }
    expect(moduleLabel(empty)).toBe('')
    expect(moduleFullName(empty)).toBe('')
    expect(moduleShortCode(empty)).toBe('')
    expect(moduleShortCode(empty, [])).toBe('')
    expect(moduleShortCode(empty, [empty])).toBe('')
    expect(moduleAccessibleName(empty)).toBe('')
    expect(moduleAccessibleName(empty, [empty])).toBe('')
  })

  it.each([
    ['ABCDEFG😀', 'ABCDEFG😀'],
    ['ABCDEFG😀tail', 'ABCDEFG😀'],
    ['ABCDEFGH😀tail', 'ABCDEFGH'],
    ['É日本語訳漢字😀続', 'É日本語訳漢字😀'],
  ])('preserves whole code points at the eight-character abbreviation cutoff (%s)', (abbreviation, code) => {
    expect(moduleShortCode({ name: 'opaque', description: 'Full name', abbreviation })).toBe(code)
  })

  it.each([
    ['ABCDEFG😀tail', 'ABCDEFG😀'],
    ['ABCDEFGH😀tail', 'ABCDEFGH'],
    ['É日本語訳漢字😀続', 'É日本語訳漢字😀'],
    ['😀Translation Bible', '😀B'],
  ])('preserves whole code points in full-name bases (%s)', (description, code) => {
    expect(moduleShortCode({ name: 'opaque', description, abbreviation: '' })).toBe(code)
  })

  it('does not split surrogate pairs at either collision cutoff', () => {
    const first = { name: 'first', description: 'Ge😀neva 1599', abbreviation: '' }
    const second = { name: 'second', description: 'Ge😀neva 1560', abbreviation: '' }
    expect(moduleShortCode(first, [first, second])).toBe('Ge😀1599')
    expect(moduleShortCode(second, [first, second])).toBe('Ge😀1560')
    expect(moduleAccessibleName(first, [first, second])).toBe('Ge😀1599, Ge😀neva 1599')

    const third = { name: 'third', description: 'Geneva 1234𝟝𝟞', abbreviation: '' }
    const fourth = { name: 'fourth', description: 'Geneva 1560', abbreviation: '' }
    expect(moduleShortCode(third, [third, fourth])).toBe('Gen1234𝟝')
    expect(moduleShortCode(fourth, [third, fourth])).toBe('Gen1560')
    expect(moduleAccessibleName(third, [third, fourth])).toBe('Gen1234𝟝, Geneva 1234𝟝𝟞')
  })

  it('prefers the trimmed description for the full name, falling back to the display label', () => {
    expect(moduleFullName({ name: 'WEB', abbreviation: 'WEB', description: ' World English Bible ' })).toBe('World English Bible')
    expect(moduleFullName({ name: 'enggnv1599eb', description: ' ', abbreviation: '' })).toBe('Geneva 1599')
  })

  it('names a translation using its code and full name', () => {
    expect(moduleAccessibleName({ name: 'WEB', abbreviation: 'WEB', description: 'World English Bible' })).toBe('WEB, World English Bible')
  })

  it.each(['WEB', 'web', '  ', ''])('omits duplicate full names or empty descriptions (%j)', (description) => {
    expect(moduleAccessibleName({ name: 'WEB', abbreviation: 'WEB', description })).toBe('WEB')
  })
})
