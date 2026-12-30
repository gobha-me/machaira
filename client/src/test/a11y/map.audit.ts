import { expect, test, type Locator, type Page } from '@playwright/test'
import { bookName } from '@machaira/scripture'
import { mapArcs } from '../../utils/crossReferenceMap'
import { audit } from './audit'
import { auditBodyText } from './bodyTextChecks'
import { mockApp } from './fixtures/app'
import { mapFixture, mapDistances } from './fixtures/map'

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 350; i++) {
    if (await target.evaluate(el => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  throw new Error('Keyboard did not reach ' + target)
}

async function expectUnclipped(target: Locator, kind: 'text' | 'box' | 'focus') {
  const issues = await target.evaluate((el, kind) => {
    const ancestors: HTMLElement[] = []
    for (let ancestor = el as HTMLElement | null; ancestor; ancestor = ancestor.parentElement) ancestors.push(ancestor)
    const positions = ancestors.map(node => ({ node, left: node.scrollLeft, top: node.scrollTop }))
    const issues: string[] = []
    const clips = (overflow: string) => /^(auto|scroll|hidden|clip)$/.test(overflow)
    const outside = (start: number, end: number, edge: number, size: number) =>
      start < edge - 1 || end > edge + size + 1 // client dimensions are rounded to whole CSS pixels
    try {
      if (kind !== 'focus') el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      if (kind === 'focus') {
        const style = getComputedStyle(el)
        if (document.activeElement !== el || !el.matches(':focus-visible') ||
            style.outlineStyle !== 'solid' || parseFloat(style.outlineWidth) <= 0) {
          issues.push('Keyboard focus or its indicator is missing')
        }
      }
      const range = document.createRange()
      range.selectNodeContents(el)
      const fragments = (kind === 'text' ? Array.from(range.getClientRects()) : [el.getBoundingClientRect()])
        .filter(rect => rect.width > 0 && rect.height > 0)
      if (!fragments.length) issues.push('No rendered fragments')
      const root = document.documentElement
      for (const rect of fragments) {
        if (outside(rect.left, rect.right, 0, root.clientWidth) || outside(rect.top, rect.bottom, 0, root.clientHeight)) {
          issues.push(`Outside document viewport: ${JSON.stringify(rect)}`)
        }
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        if (!el.contains(hit)) issues.push(`Obscured fragment: ${JSON.stringify(rect)}`)
      }
      for (const { node, left, top } of positions) {
        const css = getComputedStyle(node)
        const name = node.className || node.tagName
        if (css.visibility !== 'visible' || css.display === 'none' || Number(css.opacity) === 0 ||
            css.contentVisibility === 'hidden' || css.clip !== 'auto' || css.clipPath !== 'none') {
          issues.push(`Concealed by ${name}`)
        }
        if (left !== 0 || node.scrollLeft !== 0 ||
            ((css.overflowY === 'hidden' || css.overflowY === 'clip') && (top !== 0 || node.scrollTop !== 0))) {
          issues.push(`Required horizontal or hidden scrolling in ${name}`)
        }
        if (node === root || (node === el && kind !== 'text')) continue
        const box = node.getBoundingClientRect()
        for (const rect of fragments) {
          if ((clips(css.overflowX) && outside(rect.left, rect.right, box.left + node.clientLeft, node.clientWidth)) ||
              (clips(css.overflowY) && outside(rect.top, rect.bottom, box.top + node.clientTop, node.clientHeight))) {
            issues.push(`Clipped by ${name} (${node.clientWidth}×${node.clientHeight} client, ${node.scrollWidth}×${node.scrollHeight} scroll): ${JSON.stringify(rect)}`)
          }
        }
      }
      return issues
    } finally {
      for (const { node, left, top } of positions) node.scrollTo({ left, top, behavior: 'instant' })
    }
  }, kind)
  expect(issues, `Complete visibility of ${target}`).toEqual([])
}

// Keep the stock 66-book axis and representative links, with enough aggregate
// weight to reach the body-text cutoff without generating individual rows.
const largeTotal = 600_006
const largeMap = mapFixture()
for (const [i, count] of [250_000, 200_000, 100_000, 50_006].entries()) largeMap.edges[i]!.count = count
largeMap.totalLinks = largeMap.matchedLinks = largeTotal

for (const [width, dashed] of [[320, true], [320, false], [1280, false], [1280, true]] as const) {
  const mode = dashed ? 'dashed' : 'solid'
  test(`E-ink Map large count and caption at ${width}px / ${mode}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' })
    const checkDashedPaint = width === 320 && dashed
    try {
      const mock = await mockApp(context, 'eink')
      if (checkDashedPaint) {
        await context.addInitScript(() => {
          const painted = new WeakMap<HTMLCanvasElement, { pixel: number; alpha: number }>()
          const similarityChecked = (canvas: HTMLCanvasElement) => canvas.closest('.map-screen')
            ?.querySelector<HTMLInputElement>('.similarity-controls input[type="checkbox"]')?.checked === true
          for (const dimension of ['width', 'height'] as const) {
            const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, dimension)
            const resize = descriptor?.set
            if (!resize) throw new Error('Missing native canvas dimension setter')
            Object.defineProperty(HTMLCanvasElement.prototype, dimension, {
              ...descriptor,
              set(this: HTMLCanvasElement, value: number) {
                painted.delete(this)
                resize.call(this, value)
              }
            })
          }
          Object.assign(window, { hasDashedMapPaint: (canvas: HTMLCanvasElement) => {
            const sample = painted.get(canvas)
            if (!sample || !similarityChecked(canvas)) return false
            const x = sample.pixel % canvas.width
            const y = Math.floor(sample.pixel / canvas.width)
            const alpha = canvas.getContext('2d')?.getImageData(x, y, 1, 1).data[3] ?? 0
            return alpha >= sample.alpha
          } })
          const stroke = CanvasRenderingContext2D.prototype.stroke
          CanvasRenderingContext2D.prototype.stroke = function (...args: [path?: Path2D]) {
            const canvas = this.canvas
            const dash = this.getLineDash()
            if (!canvas.matches('.map-viewport canvas') || !similarityChecked(canvas) || painted.has(canvas) ||
                !dash.length || !dash.every(length => length > 0) || !canvas.width || !canvas.height) {
              Reflect.apply(stroke, this, args)
              return
            }
            // Read the actual backing store before and after the native dashed stroke.
            const before = this.getImageData(0, 0, canvas.width, canvas.height).data
            Reflect.apply(stroke, this, args)
            const after = this.getImageData(0, 0, canvas.width, canvas.height).data
            const index = after.findIndex((value, i) => i % 4 === 3 && value > before[i]!)
            if (index !== -1) painted.set(canvas, { pixel: Math.floor(index / 4), alpha: after[index]! })
          }
        })
      }
      await context.route('**/api/cross-reference-map', async route => {
        expect(route.request().postDataJSON()).toEqual({})
        await route.fulfill({ json: largeMap })
      })
      const page = await context.newPage()
      await page.goto('/#/map')
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'eink')
      expect(await page.evaluate(() => innerWidth)).toBe(width)
      const card = page.getByRole('region', { name: 'All Scripture', exact: true })
      const count = card.locator('.map-meta > span')
      const legend = card.locator('.legend')
      const sample = legend.locator('.line-sample')
      const caption = legend.locator('.line-sample + span')
      const similarity = page.getByRole('checkbox', { name: 'Filter by embedding similarity' })
      await expect(similarity).toBeEnabled()
      if (dashed) {
        await tabTo(page, similarity)
        await page.keyboard.press('Space')
        await expect(similarity).toBeChecked()
      } else {
        await expect(similarity).not.toBeChecked()
      }
      await expect(count).toHaveText('600,006 / 600,006 links', { useInnerText: true })
      await expect(caption).toHaveText(dashed ? 'Dashed lines show similarity-filtered links.' : 'Solid lines use link count for width.', { useInnerText: true })
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await expectUnclipped(card.getByRole('heading', { name: 'All Scripture', exact: true }), 'text')
      for (const target of [count, caption]) {
        await expect(target).toHaveCSS('font-size', '16px')
        await expect(target).toHaveCSS('line-height', '24px')
        await expectUnclipped(target, 'text')
      }
      expect((await auditBodyText(page)).filter(f => / > div\.(map-meta|legend)(:nth-of-type\(\d+\))? > span/.test(f.node))).toEqual([])
      await expect(sample).toHaveCSS('border-top-style', mode)
      await expect(sample).toHaveCSS('border-top-width', '2px')
      await expectUnclipped(sample, 'box')

      const viewport = card.getByRole('region', { name: 'Map viewport' })
      const axes = viewport.getByRole('button')
      await expect(axes).toHaveCount(66)
      const zoom = card.getByRole('button', { name: 'Zoom in' })
      await tabTo(page, zoom)
      const stops = await axes.all()
      for (const stop of [zoom, viewport, ...stops]) {
        await expectUnclipped(stop, 'focus')
        await page.keyboard.press('Tab')
      }
      await expect(axes.first()).toHaveAccessibleName('Gen — Explore Genesis')
      await expect(axes.last()).toHaveAccessibleName('Rev — Explore Revelation')
      if (checkDashedPaint) {
        await expect.poll(() => viewport.locator('canvas').evaluate(canvas =>
          (window as unknown as { hasDashedMapPaint: (canvas: HTMLCanvasElement) => boolean })
            .hasDashedMapPaint(canvas as HTMLCanvasElement)
        ), { message: '320px dashed E-ink Map strokes paint the current canvas frame' }).toBe(true)
      }
      if (dashed) {
        await tabTo(page, similarity)
        await page.keyboard.press('Space')
        await expect(similarity).not.toBeChecked()
        await expect(caption).toHaveText('Solid lines use link count for width.')
        await expect(sample).toHaveCSS('border-top-style', 'solid')
      }
      mock.assertMocked()
    } finally { await context.close() }
  })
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

test('visible map labels match accessible names at both audit widths', async ({ browser }) => {
  for (const width of [320, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    try {
      const mock = await mockApp(context, 'paper')
      const page = await context.newPage()
      await page.goto('/#/map')
      await expect(page.locator('.axis-node')).toHaveCount(66)
      const result = await audit(page, { screen: 'map diagram', viewport: width, theme: 'paper' }, [])
      expect(result.findings.filter(f => f.rule === 'label-content-name-mismatch')).toEqual([])
      mock.assertMocked()
    } finally { await context.close() }
  }
})
