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
    expect(moduleShortCode({ name: 'opaque', description: '  Long translation name  ', abbreviation: '  ' })).toBe('Long')
  })

  it('uses the Geneva display alias with no abbreviation for either catalog ID', () => {
    expect(moduleShortCode({ name: 'Geneva1599', description: '', abbreviation: '' })).toBe('Geneva')
  })

  it.each([
    ['International Standard Version', 'Intern'],
    ['American Standard', 'American'],
    ['Revised Standard', 'Revised'],
    ['New American Standard Bible 1995', 'New'],
  ])('uses the first word of %s when it fits, otherwise its first six characters', (description, code) => {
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

  it('keeps both base codes without throwing when a collision has no digit runs', () => {
    const first = { name: 'first', description: 'Revised Standard', abbreviation: '' }
    const second = { name: 'second', description: 'Revised Version', abbreviation: '' }
    const installed = [first, second]
    expect(moduleShortCode(first, installed)).toBe('Revised')
    expect(moduleShortCode(second, installed)).toBe('Revised')
    expect(moduleAccessibleName(first, installed)).toBe('Revised, Revised Standard')
    expect(moduleAccessibleName(second, installed)).toBe('Revised, Revised Version')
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
