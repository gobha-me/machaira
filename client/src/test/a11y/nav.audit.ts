import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { audit, scopeKey, type BaselineEntry } from './audit'
import { renderReportOnly } from './reportOnly'
import { mockApp, themes } from './fixtures/app'

const baseline = JSON.parse(readFileSync(new URL('./baseline.json', import.meta.url), 'utf8')) as BaselineEntry[]
const labels = ['Read', 'Study', 'Search', 'Journal', 'More']

// Check both the label's own box and its containing tab: an intrinsically sized
// flex child may overflow the tab without having scrollWidth > clientWidth.
async function measureTabs(page: Page, width: number) {
  const metrics = await page.locator('.tab-bar .tab').evaluateAll(tabs => tabs.map(tab => {
    const label = tab.querySelector<HTMLElement>('.tab-label')!
    const style = getComputedStyle(label)
    const box = label.getBoundingClientRect()
    const target = tab.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(label)
    const rects = [...range.getClientRects()]
    return {
      text: label.innerText,
      width: target.width, height: target.height, left: target.left, right: target.right,
      labelWidth: box.width, labelHeight: box.height,
      clientWidth: label.clientWidth, scrollWidth: label.scrollWidth,
      fontSize: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight),
      textOverflow: style.textOverflow,
      labelFits: box.left >= target.left - 0.1 && box.right <= target.right + 0.1 &&
        box.top >= target.top - 0.1 && box.bottom <= target.bottom + 0.1,
      textFits: rects.length > 0 && rects.every(rect =>
        rect.left >= Math.max(box.left, target.left) - 0.1 &&
        rect.right <= Math.min(box.right, target.right) + 0.1 &&
        rect.top >= target.top && rect.bottom <= target.bottom),
      lines: new Set(rects.map(rect => rect.top)).size
    }
  }))
  const violations: string[] = []
  if (metrics.length !== 5) violations.push(`Expected five tabs, got ${metrics.length}`)
  for (const [index, m] of metrics.entries()) {
    if (m.text !== labels[index]) violations.push(`Unexpected tab label ${m.text}`)
    if (m.width < 44 || m.height < 44) violations.push(`${m.text}: target below 44×44`)
    if (Math.abs(m.width - width / 5) > 1 || Math.abs(m.left - index * width / 5) > 1 ||
      Math.abs(m.right - (index + 1) * width / 5) > 1) violations.push(`${m.text}: unequal/misaligned column`)
    if (m.scrollWidth > m.clientWidth || !m.labelFits || !m.textFits) violations.push(`${m.text}: label overflow/clipping`)
    if (m.textOverflow === 'ellipsis') violations.push(`${m.text}: ellipsis`)
    if (m.lines !== 1 || !Number.isFinite(m.lineHeight) || Math.abs(m.labelHeight - m.lineHeight) > 1) {
      violations.push(`${m.text}: not a single line box`)
    }
  }
  return { metrics, violations }
}

async function checkTabs(page: Page, width: number, fontSize: number) {
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(nav).toHaveCount(1)
  const tabs = nav.getByRole('button')
  await expect(tabs).toHaveCount(5)
  for (const [i, label] of labels.entries()) {
    const tab = tabs.nth(i)
    await expect(tab).toBeVisible()
    await expect(tab.locator('.tab-label')).toBeVisible()
    await expect(tab.locator('.tab-label')).toHaveText(label)
    await expect(tab).toHaveAccessibleName(label)
  }
  const { metrics, violations } = await measureTabs(page, width)
  expect(violations, JSON.stringify(metrics)).toEqual([])
  for (const m of metrics) expect(m.fontSize, m.text).toBeCloseTo(fontSize, 4)
  console.log(`${width}px tabs: ${JSON.stringify(metrics)}`)
}

async function checkSheet(page: Page) {
  await page.getByRole('button', { name: 'More', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'More' })
  await expect(dialog).toBeVisible()
  const rows = dialog.locator('.more-row')
  await expect(rows).toHaveCount(3)
  for (const [i, label] of ['Settings', 'Library', 'Map'].entries()) {
    const row = rows.nth(i)
    await expect(row).toBeVisible()
    await expect(row).toHaveAccessibleName(label)
    await expect(row).toHaveText(label)
  }
  const geometry = await dialog.locator('.more-sheet').evaluate(sheet => {
    const sheetBox = sheet.getBoundingClientRect()
    const children = [...sheet.children].map(child => {
      const box = child.getBoundingClientRect()
      const text = document.createRange()
      text.selectNodeContents(child)
      const content = [...text.getClientRects()]
      return {
        text: child.textContent?.trim(), height: box.height, row: child.classList.contains('more-row'),
        scrollWidth: child.scrollWidth, clientWidth: child.clientWidth,
        scrollHeight: child.scrollHeight, clientHeight: child.clientHeight,
        fits: box.left >= sheetBox.left && box.right <= sheetBox.right &&
          box.top >= sheetBox.top && box.bottom <= sheetBox.bottom &&
          content.every(rect => rect.left >= box.left && rect.right <= box.right &&
            rect.top >= box.top && rect.bottom <= box.bottom)
      }
    })
    return {
      fits: sheetBox.left >= 0 && sheetBox.right <= innerWidth && sheetBox.top >= 0 && sheetBox.bottom <= innerHeight,
      scrollWidth: sheet.scrollWidth, clientWidth: sheet.clientWidth,
      scrollHeight: sheet.scrollHeight, clientHeight: sheet.clientHeight, children
    }
  })
  expect(geometry.fits).toBe(true)
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth)
  expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.clientHeight)
  for (const child of geometry.children) {
    expect(child.fits, JSON.stringify(child)).toBe(true)
    expect(child.scrollWidth, child.text).toBeLessThanOrEqual(child.clientWidth)
    expect(child.scrollHeight, child.text).toBeLessThanOrEqual(child.clientHeight)
    if (child.row) expect(child.height, child.text).toBeGreaterThanOrEqual(56)
  }
  console.log(`More sheet: ${JSON.stringify(geometry)}`)
}

for (const theme of themes) for (const width of [320, 375, 390]) {
  test(`${theme} / ${width}px: five phone tabs fit; capped labels and More sheet at 320px`, async ({ browser }, info) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' })
    try {
      const mock = await mockApp(context, theme)
      const page = await context.newPage()
      await page.goto('http://127.0.0.1:4178/#/read/WEB/Gen/1')
      await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await expect(page.locator('.feature-error')).toHaveCount(0)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      expect(await page.evaluate(() => [...document.fonts].filter(face => face.status === 'error').map(face => face.family))).toEqual([])
      console.log(`Theme: ${theme}`)
      await checkTabs(page, width, 12)
      if (width === 320) {
        for (const scale of [1.3, 1.6]) {
          // Set the same root CSS variable that App uses for scripture text size;
          // exercise the nav cap even above the settings store's upper bound.
          await page.evaluate(scale => document.documentElement.style.setProperty('--vs', String(scale)), scale)
          console.log(`Root scale: ${scale}`)
          await checkTabs(page, width, 15.6)
        }
        await page.evaluate(() => document.documentElement.style.setProperty('--vs', '1.3'))
        await checkSheet(page)
        const observation = await audit(page, { screen: 'More sheet', theme, viewport: width }, baseline)
        await info.attach('More sheet axe findings', { body: JSON.stringify(observation), contentType: 'application/json' })
        mkdirSync('a11y-report', { recursive: true })
        const reportPath = `a11y-report/report-only-more-sheet-${theme}-${width}.md`
        writeFileSync(reportPath, renderReportOnly([observation], [scopeKey(observation)]))
        await info.attach('More sheet report-only findings', { path: reportPath, contentType: 'text/markdown' })
        expect(observation.findings.filter(f => f.disposition === 'new'), 'New accessibility violations').toEqual([])
      }
      expect([...mock.blocked]).toEqual([])
      mock.assertMocked()
    } finally {
      await context.close()
    }
  })
}

test('negative fixture: 320px detector rejects clipped and wrapped labels', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 })
  await page.setContent(`<!doctype html><html lang="en"><title>Nav geometry fixture</title>
    <style>
      body { margin: 0 }
      .tab-bar { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)) }
      .tab { display: flex; flex-direction: column; align-items: center; justify-content: center;
        border: 0; padding: 0; min-width: 0; height: 56px }
      .tab-label { font: 12px/16px sans-serif; white-space: nowrap }
    </style>
    <nav class="tab-bar">${labels.map(label => `<button class="tab"><span class="tab-label">${label}</span></button>`).join('')}</nav>
  </html>`)
  expect((await measureTabs(page, 320)).violations).toEqual([])
  await page.addStyleTag({ content: '.tab:nth-child(4) .tab-label { width: 20px; overflow: hidden; text-overflow: ellipsis }' })
  expect((await measureTabs(page, 320)).violations).toContain('Journal: label overflow/clipping')
  await page.addStyleTag({ content: '.tab:nth-child(4) .tab-label { white-space: normal; overflow-wrap: anywhere; overflow: visible; text-overflow: clip }' })
  expect((await measureTabs(page, 320)).violations).toContain('Journal: not a single line box')
})
