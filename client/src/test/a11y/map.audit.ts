import { expect, test, type Locator, type Page } from '@playwright/test'
import { bookName } from '@machaira/scripture'
import { mapArcs } from '../../utils/crossReferenceMap'
import { audit } from './audit'
import { mockApp } from './fixtures/app'
import { mapFixture, mapDistances } from './fixtures/map'

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 350; i++) {
    if (await target.evaluate(el => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  throw new Error('Keyboard did not reach ' + target)
}

test('map keyboard zoom, pan, reset, drill-down and list navigation', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 }, reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'paper')
    const page = await context.newPage()
    await page.goto('/#/map')
    const zoom = page.getByRole('button', { name: 'Zoom in' })
    const reset = page.getByRole('button', { name: /^Reset \d+% map view$/ })
    await expect(page.getByRole('heading', { name: 'The cross-link map' })).toBeVisible()
    await expect(page.locator('.axis-node')).toHaveCount(66)
    await tabTo(page, zoom)
    await page.keyboard.press('Enter')
    await expect(reset).toContainText('150%')
    const viewport = page.getByRole('region', { name: 'Map viewport' })
    await expect(viewport).toBeVisible({ timeout: 1000 })
    await tabTo(page, viewport)
    const transform = () => page.locator('canvas').evaluate(el => {
      const { e, f } = (el as HTMLCanvasElement).getContext('2d')!.getTransform()
      return { x: e, y: f }
    })
    const prior = await transform()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => (await transform()).x).toBeLessThan(prior.x)
    const right = await transform()
    await page.keyboard.press('ArrowLeft')
    await expect.poll(async () => (await transform()).x).toBeGreaterThan(right.x)
    const beforeDown = await transform()
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await transform()).y).toBeLessThan(beforeDown.y)
    const down = await transform()
    await page.keyboard.press('ArrowUp')
    await expect.poll(async () => (await transform()).y).toBeGreaterThan(down.y)
    await tabTo(page, page.getByRole('button', { name: 'Zoom out' }))
    await page.keyboard.press('Enter')
    await expect(reset).toContainText('100%')
    await tabTo(page, zoom)
    await page.keyboard.press('Enter')
    await expect(reset).toContainText('150%')
    await tabTo(page, reset)
    await page.keyboard.press('Enter')
    await expect(reset).toContainText('100%')
    await tabTo(page, page.getByRole('button', { name: 'Gen — Explore Genesis', exact: true }))
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Genesis', exact: true })).toBeVisible()
    await tabTo(page, page.getByRole('button', { name: '1 — Explore Genesis 1', exact: true }))
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
    // Direct axis passage navigation and its list alternative both work without a pointer.
    await tabTo(page, page.getByRole('button', { name: '1 — Explore Genesis 1:1', exact: true }))
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/read\/WEB\/Gen\/1/)
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'The cross-link map' })).toBeVisible()
    await tabTo(page, page.getByRole('button', { name: 'Show accessible list' }))
    await page.keyboard.press('Enter')
    await expect(page.locator('ul.link-list')).toBeVisible()
    const link = page.getByRole('button', { name: 'Genesis 1:1', exact: true }).first()
    await tabTo(page, link)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/read\/WEB\/Gen\/1/)
    mock.assertMocked()
  } finally { await context.close() }
})

test('accessible directed list matches the rendered filtered canvas data', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'ink')
    await context.addInitScript(() => {
      const curves = { values: [] as number[][] }
      Object.assign(window, { auditMapCurves: curves })
      const translate = CanvasRenderingContext2D.prototype.translate
      CanvasRenderingContext2D.prototype.translate = function (x, y) {
        if (this.canvas.closest('.map-viewport')) curves.values = []
        return translate.call(this, x, y)
      }
      const curve = CanvasRenderingContext2D.prototype.quadraticCurveTo
      CanvasRenderingContext2D.prototype.quadraticCurveTo = function (cpx, cpy, x, y) {
        if (this.canvas.closest('.map-viewport')) curves.values.push([cpx, cpy, x, y])
        return curve.call(this, cpx, cpy, x, y)
      }
    })
    const page = await context.newPage()
    await page.goto('/#/map')
    await expect(page.locator('.axis-node')).toHaveCount(66)
    await page.getByLabel('Book', { exact: true }).selectOption('Gen')
    await expect(page.getByRole('heading', { name: 'Genesis', exact: true })).toBeVisible()
    await page.getByLabel('Chapter', { exact: true }).selectOption('1')
    await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
    const scope = { book: 'Gen', chapter: 1 }
    const payload = mapFixture(scope)
    const filter = { distances: mapDistances(scope), maximum: 1 }
    await page.getByRole('checkbox', { name: /Colour and filter/ }).check()
    await page.getByRole('slider').fill('1')
    const visible = payload.edges.filter((_, i) => filter.distances[i] !== null && filter.distances[i]! <= 1)
    const dimensions = await page.locator('canvas').evaluate(el => ({ width: el.clientWidth, height: el.clientHeight }))
    const arcs = mapArcs(payload, dimensions.width, dimensions.height, filter)
    expect(arcs.map(arc => arc.edge)).toEqual(visible)
    const expectedCurves = arcs.map(arc => [(arc.x1 + arc.x2) / 2, arc.y - arc.rise * 2, arc.x2, arc.y])
    await expect.poll(() => page.evaluate(() => (window as unknown as { auditMapCurves: { values: number[][] } }).auditMapCurves.values)).toEqual(expectedCurves)
    await page.getByRole('button', { name: 'Show accessible list' }).click()
    const rows = page.getByRole('list').filter({ has: page.getByRole('button', { name: 'Genesis 1:1', exact: true }).first() }).locator('li')
    await expect(rows).toHaveCount(visible.length)
    const labels = new Map(payload.nodes.map(node => [node.id, node.label]))
    const label = (reference: string) => { const [book, chapter, verse] = reference.split('.'); return `${bookName(book!)} ${chapter}:${verse}` }
    for (const [i, edge] of visible.entries()) {
      await expect(rows.nth(i)).toContainText(`${labels.get(edge.source)} → ${labels.get(edge.target)} · ${edge.count} links`)
      await expect(rows.nth(i).getByRole('button', { name: label(edge.sample.source), exact: true })).toBeEnabled()
      await expect(rows.nth(i).getByRole('button', { name: label(edge.sample.target), exact: true })).toBeEnabled()
    }
    mock.assertMocked()
  } finally { await context.close() }
})

test('all 66 map targets fit without overlap and match their names at both audit widths', async ({ browser }) => {
  for (const width of [320, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    try {
      const mock = await mockApp(context, 'paper')
      const page = await context.newPage()
      await page.goto('/#/map')
      await expect(page.locator('.axis-node')).toHaveCount(66)
      for (const screen of ['map diagram', 'map similarity']) {
        if (screen === 'map similarity') {
          await page.getByRole('checkbox', { name: /Colour and filter/ }).check()
          await expect(page.getByRole('slider')).toBeVisible()
        }
        const buttons = page.locator('button.axis-node')
        await expect(buttons).toHaveCount(66)
        const usable = await buttons.evaluateAll(nodes => {
          const rects = nodes.map(node => node.getBoundingClientRect())
          return rects.filter((r, i) => r.width >= 24 && r.height >= 24
            && r.left >= 0 && r.right <= window.innerWidth
            && rects.every((other, j) => i === j || r.right <= other.left || other.right <= r.left
              || r.bottom <= other.top || other.bottom <= r.top)).length
        })
        expect(usable, `${screen} at ${width}px`).toBe(66)
        const result = await audit(page, { screen, viewport: width, theme: 'paper' }, [])
        expect(result.findings.filter(f => ['label-content-name-mismatch', 'target-size'].includes(f.rule))).toEqual([])
        const spacing = await page.addStyleTag({
          content: '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }'
        })
        const contained = await buttons.evaluateAll(nodes => nodes.filter(node => {
          const button = node.getBoundingClientRect()
          const range = document.createRange()
          range.selectNodeContents(node.querySelector('span')!)
          const text = range.getBoundingClientRect()
          return text.width > 0 && text.height > 0 && text.left >= button.left && text.right <= button.right
            && text.top >= button.top && text.bottom <= button.bottom
        }).length)
        expect(contained, `${screen} labels with increased spacing at ${width}px`).toBe(66)
        await spacing.evaluate(style => { style.parentNode!.removeChild(style) })
      }
      // A canvas drag must not suppress the next click on a wrapped button.
      const canvas = page.locator('canvas')
      await canvas.hover({ position: { x: 30, y: 30 } })
      await page.mouse.down()
      await canvas.hover({ position: { x: 60, y: 30 } })
      await page.mouse.up()
      await page.getByRole('button', { name: 'Rev — Explore Revelation' }).click()
      await expect(page.getByRole('heading', { name: 'Revelation', exact: true })).toBeVisible()
      mock.assertMocked()
    } finally { await context.close() }
  }
})
