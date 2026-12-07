import { describe, expect, it } from 'vitest'
import { motionReduced } from './theme'

describe('E-ink motion policy', () => {
  it.each([false, true])('reduces motion by default and honors an opt-out when device reduction is %s', (device) => {
    expect(motionReduced('system', 'eink', device)).toBe(true)
    expect(motionReduced('off', 'eink', device)).toBe(false)
  })
})
