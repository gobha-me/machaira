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
    ['NASB95', 'NASB95'],
    ['LONGCODE', 'LONGCO'],
    ['  WEB  ', 'WEB'],
    ['  NASB95extra  ', 'NASB95'],
  ])('uses at most six characters of abbreviation %s', (abbreviation, code) => {
    const actual = moduleShortCode({ name: 'opaque', description: 'Full translation name', abbreviation })
    expect(actual).toBe(code)
    expect([...actual].length).toBeLessThanOrEqual(6)
  })

  it('falls back to the display alias or label for absent abbreviations', () => {
    expect(moduleShortCode({ name: 'enggnv1599eb', description: '', abbreviation: '' })).toBe('Geneva')
    expect(moduleShortCode({ name: 'opaque', description: '  Long translation name  ', abbreviation: '  ' })).toBe('Long t')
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
