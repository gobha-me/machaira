import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { audit } from './audit'
import { mockApp } from './fixtures/app'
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

test('motion distinguishes siblings and counts holds without discounting negative delays', async ({ page }) => {
  await page.setContent(`<style>
    #group > div { transition: opacity 400ms -250ms }
    #group > div::after { content: "Move"; transition: transform 100ms }
  </style><section id="group"><div></div><div></div><div></div></section>`)
  await page.locator('#group > div').evaluateAll(elements => {
    const timings = [
      { duration: 150, endDelay: 500 },
      { duration: 400, endDelay: -250 },
      { duration: 150, delay: 25, endDelay: 25 }
    ]
    elements.forEach((el, i) => el.animate({ opacity: [0, 1] }, timings[i]).pause())
  })
  expect(await auditMotion(page)).toEqual([
    { rule: 'animation', node: '#group > div:nth-of-type(1)' },
    { rule: 'animation', node: '#group > div:nth-of-type(2)' },
    { rule: 'transition', node: '#group > div:nth-of-type(1)' },
    { rule: 'transition', node: '#group > div:nth-of-type(1)::after' },
    { rule: 'transition', node: '#group > div:nth-of-type(2)' },
    { rule: 'transition', node: '#group > div:nth-of-type(2)::after' },
    { rule: 'transition', node: '#group > div:nth-of-type(3)' },
    { rule: 'transition', node: '#group > div:nth-of-type(3)::after' }
  ])
})

test('reader controls fit at DPR 1 across the two-row tablet range', async ({ page, context }) => {
  const mock = await mockApp(context, 'paper')
  await page.goto('/#/read/WEB/Gen/1')
  await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  expect(await page.evaluate(() => devicePixelRatio)).toBe(1)
  for (const width of [600, 640, 699]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.locator('.trans-pick .chip-full-name')).toBeVisible()
    const bar = page.locator('.topbar')
    expect(await bar.evaluate(el => el.scrollWidth <= el.clientWidth), `overflow at ${width}px`).toBe(true)
    expect(await auditSpacing(page), `text spacing at ${width}px`).toEqual([])
  }
  mock.assertMocked()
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
