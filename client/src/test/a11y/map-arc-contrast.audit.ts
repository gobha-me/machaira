import { expect, test, type BrowserContext, type Locator } from '@playwright/test'
import { mapArcs, mapArcWeight } from '../../utils/crossReferenceMap'
import { mockApp, themes, widths } from './fixtures/app'
import { denseMapFixture, mapDistances, mapFixture } from './fixtures/map'

interface Stroke { color: string; opacity: number; width: number; end: number; dash: number[] }

function luminance(color: string) {
  const channels = color.match(/^#[0-9a-f]{6}$/i)
    ? color.slice(1).match(/../g)!.map(channel => Number.parseInt(channel, 16))
    : color.match(/^rgb\((\d+), (\d+), (\d+)\)$/)?.slice(1).map(Number)
  if (!channels) throw new Error('Expected an opaque sRGB paint: ' + color)
  const [r, g, b] = channels.map(channel => {
    const srgb = channel / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

async function recordStrokes(context: BrowserContext) {
  await context.addInitScript(() => {
    let end = 0
    let painted: Stroke[] = []
    const { translate, quadraticCurveTo, stroke } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.translate = function (x, y) {
      if (this.canvas.closest('.map-viewport')) painted = []
      return translate.call(this, x, y)
    }
    CanvasRenderingContext2D.prototype.quadraticCurveTo = function (cpx, cpy, x, y) {
      if (this.canvas.closest('.map-viewport')) end = x
      return quadraticCurveTo.call(this, cpx, cpy, x, y)
    }
    CanvasRenderingContext2D.prototype.stroke = function (path?: Path2D) {
      if (this.canvas.closest('.map-viewport')) {
        painted.push({ color: String(this.strokeStyle), opacity: this.globalAlpha, width: this.lineWidth, end, dash: this.getLineDash() })
        this.canvas.dataset.strokes = JSON.stringify(painted)
      }
      if (path) return stroke.call(this, path)
      return Reflect.apply(stroke, this, [])
    }
  })
}

function readStrokes(canvas: Locator): Promise<Stroke[]> {
  return canvas.evaluate(el => JSON.parse(el.getAttribute('data-strokes') ?? '[]'))
}

async function readWeights(canvas: Locator) {
  return (await readStrokes(canvas)).map(({ end, opacity, width }) => ({ end, opacity, width }))
}

test('Map similarity keeps the density overview when the threshold excludes no distances at 320px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    const distances = [0.5, 1.5, 0.9, 1.9]
    await context.route('**/api/cross-reference-map/similarity', route =>
      route.fulfill({ json: { state: 'ready', distances } }))
    await recordStrokes(context)
    const page = await context.newPage()
    await page.goto('/#/map')
    const canvas = page.locator('.map-viewport canvas')
    const dimensions = await canvas.evaluate(el => ({ width: el.clientWidth, height: el.clientHeight }))
    const payload = mapFixture()
    const arcs = mapArcs(payload, dimensions.width, dimensions.height)
    const weights = () => readWeights(canvas)
    await expect.poll(async () => (await weights()).length).toBe(arcs.length)
    const density = await weights()
    const sourceColors = (await readStrokes(canvas)).map(stroke => stroke.color)
    expect(density.every(stroke => stroke.opacity < 0.55)).toBe(true)

    await page.getByRole('checkbox', { name: /filter by embedding similarity/i }).check()
    const slider = page.getByRole('slider')
    await expect(slider).toHaveValue('2')
    await expect.poll(async () => (await readStrokes(canvas)).map(stroke => stroke.color))
      .not.toEqual(sourceColors)
    await expect.poll(weights).toEqual(density)
    await slider.fill('1.95')
    await expect.poll(weights).toEqual(density)

    await slider.fill('1')
    const filtered = mapArcs(payload, dimensions.width, dimensions.height, { distances, maximum: 1 })
    await expect.poll(async () => (await readStrokes(canvas)).map(stroke => stroke.end).sort((a, b) => a - b))
      .toEqual(filtered.map(arc => arc.x2).sort((a, b) => a - b))
    // The reciprocal pair now has only one direction, so both counts are one.
    expect(await weights()).toEqual(filtered.map(arc => ({ end: arc.x2, ...mapArcWeight(1, 1) })))
    mock.assertMocked()
  } finally { await context.close() }
})

test('Map preserves density when only an unscored edge is hidden at maximum 2', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    await recordStrokes(context)
    const page = await context.newPage()
    await page.goto('/#/map')
    const canvas = page.locator('.map-viewport canvas')
    await expect.poll(() => readStrokes(canvas)).toHaveLength(3)
    const weights = () => readWeights(canvas)
    const density = await weights()
    await page.getByRole('checkbox', { name: /filter by embedding similarity/i }).check()
    await expect(page.getByRole('slider')).toHaveValue('2')
    expect(mapDistances({})).toEqual([0.5, 1.5, 0.9, null])
    await expect.poll(() => readStrokes(canvas)).toHaveLength(2)
    // Acts is the middle endpoint between Psalms and Revelation.
    const acts = density.map(s => s.end).sort((a, b) => a - b)[1]
    expect(await weights()).toEqual(density.filter(s => s.end !== acts))
    await expect(page.locator('.map-explanation')).toContainText('Faint overview')
    mock.assertMocked()
  } finally { await context.close() }
})

for (const theme of [...themes, 'eink'] as const) {
  for (const filter of ['slider', 'missing score']) {
    test(`Dense overview retains stroke weights after filtering by ${filter} at ${theme}/320`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
      try {
        const mock = await mockApp(context, theme)
        const payload = denseMapFixture()
        const distances = payload.edges.map((_, i) => i ? 0.75 : filter === 'slider' ? 1.5 : null)
        await context.route('**/api/cross-reference-map', route => route.fulfill({ json: payload }))
        await context.route('**/api/cross-reference-map/similarity', route =>
          route.fulfill({ json: { state: 'ready', distances } }))
        await recordStrokes(context)
        const page = await context.newPage()
        await page.goto('/#/map')
        await expect(page.locator('.axis-node')).toHaveCount(66)
        const canvas = page.locator('.map-viewport canvas')
        const weights = () => readWeights(canvas)
        expect(payload.edges.length).toBeGreaterThan(300)
        await expect.poll(weights).toHaveLength(payload.edges.length)
        const density = await weights()
        expect(density.every(s => theme === 'eink' ? s.opacity === 1 : s.opacity < 0.55)).toBe(true)
        expect(density[0]!.width).toBeLessThan(2.5)

        await page.getByRole('checkbox', { name: /filter by embedding similarity/i }).check()
        const slider = page.getByRole('slider')
        await expect(slider).toHaveValue('2')
        if (filter === 'slider') await slider.fill('1')
        await expect.poll(weights).toHaveLength(density.length - 1)
        expect(await weights()).toEqual(density.slice(1))
        mock.assertMocked()
      } finally { await context.close() }
    })
  }
}

test('Map live hover text uses the same paired L2 distance as the visual tooltip at 320px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    const page = await context.newPage()
    await page.goto('/#/map')
    await page.getByRole('checkbox', { name: /filter by embedding similarity/i }).check()
    const canvas = page.locator('.map-viewport canvas')
    const dimensions = await canvas.evaluate(el => ({ width: el.clientWidth, height: el.clientHeight }))
    const arcs = mapArcs(mapFixture(), dimensions.width, dimensions.height, { distances: mapDistances({}), maximum: 2 })
    const arc = arcs.find(({ edge }) => [edge.source, edge.target].includes('Rev'))!
    await canvas.hover({ position: { x: (arc.x1 + arc.x2) / 2, y: arc.y - arc.rise } })
    const tooltip = page.getByRole('tooltip')
    await expect(tooltip).toContainText('L2 distance 1.00')
    await expect(page.locator('.hover-detail[aria-live="polite"]')).toHaveText(await tooltip.innerText())
    mock.assertMocked()
  } finally { await context.close() }
})

// Only unhighlighted E-ink similarity strokes use the shared dash pattern.
for (const width of widths) {
  test(`E-ink Map highlights inspected arcs in solid black above all count widths at ${width}px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    try {
      const mock = await mockApp(context, 'eink')
      await recordStrokes(context)
      const page = await context.newPage()
      await page.goto('/#/map')
      const canvas = page.locator('.map-viewport canvas')
      const strokes = () => readStrokes(canvas)
      const dimensions = await canvas.evaluate(el => ({ width: el.clientWidth, height: el.clientHeight }))
      const arcs = mapArcs(mapFixture(), dimensions.width, dimensions.height)
      for (const similarity of [false, true]) {
        if (similarity) await page.getByRole('checkbox', { name: /filter by embedding similarity/i }).check()
        await expect.poll(strokes).toHaveLength(similarity ? 2 : 3)
        const before = await strokes()
        for (const stroke of before) {
          expect(stroke).toMatchObject({ color: '#000000', opacity: 1, dash: similarity ? [6, 4] : [] })
        }
        // The single Psalms link must stand out even beside the reciprocal Revelation pair.
        const widest = Math.max(...before.map(s => s.width))
        for (const [book, label, distance] of [['Rev', 'Revelation', '1.00'], ['Ps', 'Psalms', '0.90']] as const) {
          const arc = arcs.find(a => a.edge.target === book)!
          const node = page.getByRole('button', { name: `${book} — Explore ${label}` })
          const previous = before.find(s => s.end === arc.x2)!
          if (book === 'Ps') expect(previous.width).toBeLessThan(widest)
          const expectInspection = async () => {
            await expect.poll(async () => (await strokes()).at(-1)?.width).toBeGreaterThan(widest)
            const painted = await strokes()
            expect(painted.slice(0, -1)).toEqual(before.filter(s => s.end !== arc.x2))
            expect(painted.at(-1)).toEqual({ ...previous, dash: [], width: expect.any(Number) })
            expect(painted.at(-1)!.width).toBeGreaterThanOrEqual(3)
            if (similarity) {
              const text = `L2 distance ${distance}`
              await expect(page.getByRole('tooltip')).toContainText(text)
              await expect(page.locator('.hover-detail[aria-live="polite"]')).toContainText(text)
            }
          }
          await node.focus()
          await expectInspection()
          await node.blur()
          await expect.poll(strokes).toEqual(before)
          await canvas.hover({ position: { x: (arc.x1 + arc.x2) / 2, y: arc.y - arc.rise } })
          await expectInspection()
          await page.getByRole('heading', { name: 'The cross-link map' }).hover()
          await expect.poll(strokes).toEqual(before)
        }
      }
      await page.getByRole('button', { name: 'Show accessible list' }).click()
      await expect(page.locator('.link-list li')).toHaveText([
        /Genesis → Revelation.*L2 distance 0\.50/,
        /Revelation → Genesis.*L2 distance 1\.50/,
        /Genesis → Psalms.*L2 distance 0\.90/
      ])
      mock.assertMocked()
    } finally { await context.close() }
  })
}

// Only colour themes use translucent density strokes.
for (const theme of themes) for (const width of widths) {
  test(`Map inspection strokes clear 3:1 at ${theme}/${width}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    try {
      const mock = await mockApp(context, theme)
      await recordStrokes(context)
      const page = await context.newPage()
      await page.goto('/#/map')
      const canvas = page.locator('.map-viewport canvas')
      await expect(page.locator('.axis-node')).toHaveCount(66)
      for (const target of [
        page.getByRole('button', { name: 'Zoom in', exact: true }),
        page.getByRole('button', { name: 'Show accessible list' }),
        page.getByLabel('Book', { exact: true }),
        page.getByText('Colour and filter by embedding similarity', { exact: true })
      ]) {
        const bounds = (await target.boundingBox())!
        expect(bounds.width).toBeGreaterThanOrEqual(44)
        expect(bounds.height).toBeGreaterThanOrEqual(44)
      }
      const strokes = () => readStrokes(canvas)
      const foreground = async () => (await strokes()).filter(stroke => stroke.opacity === 1)
      const card = await canvas.evaluate(el => getComputedStyle(el.closest('.map-card')!).backgroundColor)
      const assertContrast = (paint: Stroke[]) => {
        expect(paint.length).toBeGreaterThan(0)
        for (const stroke of paint) {
          const a = luminance(stroke.color), b = luminance(card)
          expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(3)
          expect(stroke.width).toBeGreaterThanOrEqual(2.5)
        }
      }

      const dimensions = await canvas.evaluate(el => ({ width: el.clientWidth, height: el.clientHeight }))
      const arcs = mapArcs(mapFixture(), dimensions.width, dimensions.height)
      await expect.poll(async () => (await strokes()).length).toBe(arcs.length)
      const density = await strokes()
      expect(density.every(stroke => stroke.opacity < 0.55)).toBe(true)
      const arc = arcs.find(({ edge }) => [edge.source, edge.target].includes('Rev'))!

      const hoverArc = () => canvas.hover({ position: { x: (arc.x1 + arc.x2) / 2, y: arc.y - arc.rise } })
      await hoverArc()
      await expect.poll(async () => (await foreground()).length).toBe(1)
      assertContrast(await foreground())
      expect((await foreground())[0]!.width).toBeGreaterThan(density.find(stroke => stroke.end === arc.x2)!.width)

      const revelation = page.getByRole('button', { name: 'Rev — Explore Revelation' })
      await revelation.hover()
      await expect.poll(async () => (await foreground()).length).toBe(1)
      assertContrast(await foreground())
      await page.getByRole('heading', { name: 'The cross-link map' }).hover()
      await expect.poll(foreground).toHaveLength(0)
      const viewport = page.getByRole('region', { name: 'Map viewport' })
      await viewport.focus()
      await page.keyboard.press('Tab')
      const genesis = page.getByRole('button', { name: 'Gen — Explore Genesis' })
      await expect(genesis).toBeFocused()
      await expect.poll(foreground).toHaveLength(arcs.length)
      assertContrast(await foreground())
      await page.keyboard.press('Shift+Tab')
      await expect(viewport).toBeFocused()
      await expect.poll(strokes).toEqual(density)

      await genesis.focus()
      await expect.poll(async () => (await foreground()).length).toBe(arcs.length)
      assertContrast(await foreground())

      await genesis.blur()
      await expect.poll(strokes).toEqual(density)

      const tooltip = page.getByRole('tooltip')
      const live = page.locator('.hover-detail[aria-live="polite"]')
      const similarity = page.getByRole('checkbox', { name: /filter by embedding similarity/i })
      await similarity.check()
      await hoverArc()
      // The two directed Genesis/Revelation scores merge into one overview arc.
      await expect(tooltip).toContainText('L2 distance 1.00')
      const inspectedOverview = await strokes()
      expect(await foreground()).toHaveLength(1)
      assertContrast(await foreground())
      expect(inspectedOverview.at(-1)!.dash).toEqual([8, 4])
      expect(inspectedOverview.at(-1)!.width).toBeGreaterThanOrEqual(1 + Math.max(...inspectedOverview.slice(0, -1).map(s => s.width)))
      await expect(live).toHaveText(await tooltip.innerText())
      await similarity.uncheck()
      await hoverArc()
      await expect(tooltip).toContainText('2 links')
      await expect(tooltip).not.toContainText('L2 distance')
      await expect(live).toHaveText(await tooltip.innerText())

      await genesis.press('Enter')
      await expect(page.getByRole('heading', { name: 'Genesis', exact: true })).toBeVisible()
      await expect.poll(async () => (await foreground()).length).toBe(mapFixture({ book: 'Gen' }).edges.length)
      const bookStrokes = await foreground()
      assertContrast(bookStrokes)
      const chapter = page.getByRole('button', { name: '22 — Explore Genesis 22' })
      await chapter.focus()
      await expect.poll(async () => Math.max(...(await foreground()).map(stroke => stroke.width)))
        .toBeGreaterThan(Math.max(...bookStrokes.map(stroke => stroke.width)))

      const bookArc = mapArcs(mapFixture({ book: 'Gen' }), dimensions.width, dimensions.height)[0]!
      await canvas.hover({ position: { x: (bookArc.x1 + bookArc.x2) / 2, y: bookArc.y - bookArc.rise } })
      await expect(chapter).toBeFocused()
      await expect(tooltip).toContainText('Genesis 1 → Revelation')
      const highlighted = await foreground()
      expect(highlighted).toHaveLength(bookStrokes.length)
      expect(highlighted.at(-1)!.width).toBeGreaterThan(Math.max(...highlighted.slice(0, -1).map(s => s.width)))
      expect(highlighted.some(s => s.width > bookStrokes[0]!.width && s.width < highlighted.at(-1)!.width)).toBe(true)

      await similarity.check()
      await page.getByRole('slider').fill('1')
      await expect.poll(async () => (await strokes()).length).toBe(2)
      expect(await foreground()).toHaveLength(2)
      assertContrast(await foreground())
      const filtered = { distances: mapDistances({ book: 'Gen' }), maximum: 1 }
      const inspected = mapArcs(mapFixture({ book: 'Gen' }), dimensions.width, dimensions.height, filtered)
        .find(({ edge }) => edge.target === 'Rev')!
      await canvas.hover({ position: { x: (inspected.x1 + inspected.x2) / 2, y: inspected.y - inspected.rise } })
      await expect.poll(async () => (await strokes()).at(-1)?.end).toBe(inspected.x2)
      const hovered = await strokes()
      expect(hovered.at(-1)!.dash.length).toBeGreaterThan(0)
      expect(hovered.slice(0, -1).every(stroke => stroke.dash.length === 0)).toBe(true)
      expect(await foreground()).toHaveLength(2)
      assertContrast(await foreground())
      await page.getByRole('button', { name: 'Show accessible list' }).click()
      const list = page.locator('ul.link-list')
      await expect(list.locator(':scope > li')).toHaveCount(2)
      await expect(list).toContainText('L2 distance 0.50', { timeout: 1000 })
      await expect(list).toContainText('L2 distance 0.90', { timeout: 1000 })
      mock.assertMocked()
    } finally { await context.close() }
  })
}
