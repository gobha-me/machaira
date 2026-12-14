import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { audit } from './audit'
import { auditFocus, auditSpacing, auditMotion, desktopZoom } from './manualChecks'

test.use({ reducedMotion: 'reduce' })

test('reduced motion permits only brief opacity fades, including on pseudo-elements', async ({ page }) => {
  await page.setContent(readFileSync(new URL('./fixtures/motion-negative.html', import.meta.url), 'utf8'))
  // A completed entrance effect must still fail when the screen settles.
  await page.locator('#move').evaluate(el => el.getAnimations()[0]?.finish())
  expect(await auditMotion(page)).toEqual([
    { rule: 'animation', node: '#slow' },
    { rule: 'animation', node: '#move' },
    { rule: 'animation', node: '#loop' },
    { rule: 'animation', node: '#loop::after' },
    { rule: 'transition', node: '#mixed' },
    { rule: 'transition', node: '#delayed::before' }
  ])
  expect(await page.locator('#move').evaluate(el => getComputedStyle(el).animationFillMode)).toBe('none')
})

test('the zoom fixture passes at normal desktop size', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.setContent(readFileSync(new URL('./fixtures/zoom-negative.html', import.meta.url), 'utf8'))
  const result = await audit(page, { screen: 'fixture', theme: 'paper', viewport: 1280 }, [])
  expect(result.findings.filter(f => f.disposition === 'new')).toEqual([])
  expect(await auditSpacing(page)).toEqual([])
  expect(await auditFocus(page)).toEqual([])
})

test.describe('200% desktop zoom', () => {
  test.use(desktopZoom)
  test('exposes zoom-only axe, focus and spacing failures', async ({ page }) => {
    await page.setContent(readFileSync(new URL('./fixtures/zoom-negative.html', import.meta.url), 'utf8'))
    const result = await audit(page, { screen: 'fixture', theme: 'paper', viewport: 640 }, [])
    expect(result.findings).toContainEqual(expect.objectContaining({ rule: 'color-contrast', disposition: 'new' }))
    expect(await auditSpacing(page)).toContainEqual({ rule: 'text-clipped', node: '#lost' })
    expect(await auditFocus(page)).toContainEqual({ rule: 'focus-indicator', node: '#stop' })
  })
})
