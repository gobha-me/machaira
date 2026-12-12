// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { applyVars, motionReduced } from './theme'

describe('E-ink motion policy', () => {
  it.each([false, true])('reduces motion by default and honors an opt-out when device reduction is %s', (device) => {
    expect(motionReduced('system', 'eink', device)).toBe(true)
    expect(motionReduced('off', 'eink', device)).toBe(false)
  })
})


describe('E-ink palette', () => {
  it('applies black and white tokens and restores the stored accent on returning to Paper', () => {
    const element = document.createElement('div')
    const accent = '#3B5280'
    applyVars(element, { theme: 'eink', accent, textScale: 1.2 })
    expect(element.dataset.theme).toBe('eink')
    for (const token of ['ink', 'muted', 'line', 'gold', 'accent']) {
      expect(element.style.getPropertyValue('--' + token)).toBe('#000000')
    }
    for (const token of ['paper', 'card', 'soft', 'on-accent']) {
      expect(element.style.getPropertyValue('--' + token)).toBe('#FFFFFF')
    }
    expect(element.style.getPropertyValue('--vs')).toBe('1.2')

    applyVars(element, { theme: 'paper', accent, textScale: 1.2 })
    expect(element.dataset.theme).toBe('paper')
    expect(element.style.getPropertyValue('--accent')).toBe(accent)
  })
})
