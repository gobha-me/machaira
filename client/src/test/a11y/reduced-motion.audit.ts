import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { auditMotion } from './manualChecks'
import { variantJourneys, variantThemes, visitVariant, zoomViewport } from './fixtures/variantScreens'

// The compact layout exposes the passage tools drawer and its open states.
test.use({ viewport: zoomViewport, reducedMotion: 'reduce', serviceWorkers: 'block' })

test('computed motion fixture rejects unsafe motion and accepts brief fades', async ({ page }) => {
  await page.setContent(readFileSync(new URL('./fixtures/motion-negative.html', import.meta.url), 'utf8'))
  const findings = await auditMotion(page)
  expect(findings.map(({ rule, node }) => [node, rule]).sort()).toEqual([
    ['#all', 'transition'],
    ['#delayed::after', 'transition'],
    ['#listed', 'transition'],
    ['#long-fade', 'animation'],
    ['#long-transition', 'transition'],
    ['#repeat', 'animation'],
    ['#slide', 'animation'],
    ['#smooth', 'scroll-behavior'],
    ['#spinner::before', 'animation'],
    ['#transform', 'transition'],
    ['#ungenerated::before', 'animation']
  ])
  const values = new Map(findings.map(({ node, value }) => [node, value]))
  expect(values.get('#transform')).toMatch(/transform.*400ms/)
  expect(values.get('#slide')).toMatch(/slide.*transform/)
  expect(values.get('#spinner::before')).toMatch(/spin.*infinite/)
  expect(values.get('#smooth')).toBe('smooth')
  expect(values.get('#listed')).toMatch(/translate.*100ms/)
  expect(values.get('#delayed::after')).toMatch(/opacity.*200ms.*1ms/)
  await expect(page.locator('#slide')).toHaveCSS('animation-fill-mode', 'none')
})

test('computed animation timing includes holds and distinguishes sibling selectors', async ({ page }) => {
  await page.setContent('<section id="group"><div></div><div></div><div></div></section>')
  await page.locator('#group > div').evaluateAll(elements => {
    const timings = [
      { duration: 150, endDelay: 51 },
      { duration: 201, endDelay: -200 },
      { duration: 150, delay: 25, endDelay: 25 }
    ]
    elements.forEach((element, index) => element.animate({ opacity: [0, 1] }, timings[index]).pause())
  })
  expect(await auditMotion(page)).toEqual([
    { rule: 'animation', node: '#group > div:nth-of-type(1)', value: 'Web animation [opacity], duration 150ms, delay 0ms, end delay 51ms, iterations 1' },
    { rule: 'animation', node: '#group > div:nth-of-type(2)', value: 'Web animation [opacity], duration 201ms, delay 0ms, end delay -200ms, iterations 1' }
  ])
})

for (const theme of variantThemes) for (const journey of variantJourneys) {
  test(`reduced motion / ${theme} / ${journey.name}`, async ({ page }) => {
    await visitVariant(page, theme, journey, async state => {
      expect.soft(await auditMotion(page), state).toEqual([])
    })
  })
}
