import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { mockApp, themes, type Theme } from './fixtures/app'

const dense = ['Genesis 1:1', 'Genesis 1:2', 'Gideon 1:1', 'Genesis 1:3']
const isolated = 'Gen 1'
const content = [
  ...dense,
  'A line of plain text.',
  'Another line of plain text.',
  isolated,
  'A final line of plain text.',
].join('  \n') + '\n\n' +
  ('This paragraph wraps naturally across several lines. ').repeat(3) + 'See Genesis 1:1.'
const citations = [...dense, isolated].filter(label => label !== 'Gideon 1:1')
  .map(label => ({ label, sourceId: 'S1' }))

async function openReply(page: Page, context: BrowserContext, theme: Theme | 'eink', width: number,
  content: string, citations: { label: string; sourceId: string | null }[]) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width, height: 900 })
  const mock = await mockApp(context, theme)
  const summary = { id: 'saved', title: 'Genesis', createdAt: 100, updatedAt: 100 }
  const message = { id: 'answer', role: 'assistant', status: 'complete', createdAt: 100, content, citations }
  await page.route('**/api/ai/provider', route => route.fulfill({
    json: { available: true },
  }))
  await page.route('**/api/ai/conversations', route => route.fulfill({ json: { conversations: [summary] } }))
  await page.route('**/api/ai/conversations/saved', route => route.fulfill({
    json: { conversation: { ...summary, messages: [message] } },
  }))
  await page.goto('/#/read/WEB/Gen/1')
  await expect(page.getByRole('heading', { name: 'Genesis 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Study partner', exact: true }).click()
  return mock
}

for (const theme of [...themes, 'eink'] as const) for (const width of [320, 390, 768, 1280]) {
  test(`${theme} ${width}px: citation hit regions preserve reply line spacing and focus`, async ({ page, context }) => {
    const mock = await openReply(page, context, theme, width, content, citations)
    const reply = page.locator('.assistant-message')
    const links = reply.locator('a.scripture-reference')
    const status = reply.getByLabel('Gideon 1:1, unverified reference')
    const copy = page.getByRole('button', { name: /^Copy response/ })
    await expect(links).toHaveText(['Genesis 1:1', 'Genesis 1:2', 'Genesis 1:3', isolated, 'Genesis 1:1'])
    await expect(status).toHaveText('Gideon 1:1 (unverified)')
    await page.evaluate(() => document.fonts.ready.then(() => undefined))

    const geometry = await reply.evaluate(node => {
      const selector = 'a.scripture-reference, .citation-status, .copy-response'
      const paragraph = node.querySelector('p')!
      const control = paragraph.cloneNode(true) as HTMLElement
      for (const target of control.querySelectorAll(selector)) target.replaceWith(target.textContent ?? '')
      const paragraphHeight = paragraph.getBoundingClientRect().height
      paragraph.after(control)
      const controlHeight = control.getBoundingClientRect().height
      control.remove()
      const targets = [...node.closest('.message')!.querySelectorAll(selector)]
      const regions = targets.map(target => {
        const range = document.createRange()
        range.selectNodeContents(target)
        const ink = range.getBoundingClientRect()
        const { left, right, top: boxTop, bottom: boxBottom, height } = target.getBoundingClientRect()
        const label = target.textContent?.trim() ?? ''
        const probes = [.15, .5, .85].map(fraction => {
          const x = left + fraction * (right - left)
          const middle = (boxTop + boxBottom) / 2
          const step = .25
          const owns = (y: number) => document.elementFromPoint(x, y)?.closest(selector) === target
          let top = middle
          let bottom = middle
          const ownsCenter = owns(middle)
          if (ownsCenter) {
            while (top > middle - 64 && owns(top - step)) top -= step
            while (bottom < middle + 64 && owns(bottom + step)) bottom += step
          }
          return { x, top, bottom, height: ownsCenter ? bottom - top + step : 0,
            ownsInterior: owns(boxTop + 1) && ownsCenter && owns(boxBottom - 1),
            overflows: owns(boxTop - 1) || owns(boxBottom + 1) }
        })
        return { label, left, right, top: boxTop, bottom: boxBottom, height,
          inkTop: ink.top, inkBottom: ink.bottom, probes }
      })
      return { paragraphHeight, controlHeight, lineHeight: parseFloat(getComputedStyle(paragraph).lineHeight),
        wrapHeight: node.querySelectorAll('p')[1]!.getBoundingClientRect().height,
        regions }
    })
    console.log(`geometry ${theme}/${width} ${JSON.stringify(geometry)}`)
    expect.soft(geometry.lineHeight).toBeGreaterThanOrEqual(24)
    expect.soft(geometry.paragraphHeight).toBe(geometry.controlHeight)
    expect.soft(geometry.paragraphHeight).toBe(8 * geometry.lineHeight)
    expect.soft(geometry.wrapHeight).toBeGreaterThan(geometry.lineHeight)
    expect.soft(geometry.wrapHeight % geometry.lineHeight).toBe(0)
    for (const [index, region] of geometry.regions.entries()) {
      const goal = width <= 768 && (region.label === isolated || index === 1 || index >= 4) ? 44 : 24
      expect.soft(region.height, region.label).toBeGreaterThanOrEqual(goal)
      for (const probe of region.probes) {
        expect.soft(probe.ownsInterior, region.label).toBe(true)
        expect.soft(probe.overflows, region.label).toBe(false)
        expect.soft(probe.height, region.label).toBeGreaterThanOrEqual(goal - .25)
      }
      for (const other of geometry.regions.slice(index + 1)) {
        const pair = `${region.label} and ${other.label}`
        expect.soft(region.right <= other.left || other.right <= region.left
          || region.bottom <= other.top || other.bottom <= region.top, pair).toBe(true)
        expect.soft(Math.hypot((region.left + region.right - other.left - other.right) / 2,
          (region.top + region.bottom - other.top - other.bottom) / 2), pair).toBeGreaterThanOrEqual(24)
      }
    }

    await copy.focus()
    for (const link of await links.all()) {
      await page.keyboard.press('Tab')
      await expect(link).toBeFocused()
      const ring = await link.evaluate(element => {
        const ring = [element, ...element.querySelectorAll('*')].find(candidate => {
          const style = getComputedStyle(candidate)
          return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2
        })
        if (!ring) return null
        const style = getComputedStyle(ring)
        const bounds = ring.getBoundingClientRect()
        const border = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
        const range = document.createRange()
        range.selectNodeContents(element)
        const ink = range.getBoundingClientRect()
        let visible = bounds.left - border >= 0 && bounds.right + border <= innerWidth
          && bounds.top - border >= 0 && bounds.bottom + border <= innerHeight
        for (let parent = ring.parentElement; parent; parent = parent.parentElement) {
          const clip = parent.getBoundingClientRect()
          const { overflowX, overflowY } = getComputedStyle(parent)
          if (overflowX !== 'visible') visible &&= bounds.left - border >= clip.left && bounds.right + border <= clip.right
          if (overflowY !== 'visible') visible &&= bounds.top - border >= clip.top && bounds.bottom + border <= clip.bottom
        }
        return { visible, height: bounds.height, inkHeight: ink.height, color: style.outlineColor }
      })
      expect.soft(ring).not.toBeNull()
      if (ring) {
        expect.soft(ring.visible).toBe(true)
        expect.soft(ring.height).toBeLessThanOrEqual(ring.inkHeight + 4)
        if (theme === 'eink') expect.soft(ring.color).toBe('rgb(0, 0, 0)')
      }
    }
    mock.assertMocked()
  })
}

test('768px citations and Copy keep their full targets and receive their own input', async ({ page, context }) => {
  const labels = ['Genesis 1:1', 'Genesis 1:2', 'Genesis 1:3', 'Gen 1']
  const original = labels.slice(0, 3).join(', ') + ', Gideon 1:1 and Gen 1.'
  const mock = await openReply(page, context, 'paper', 768, original,
    labels.map((label, index) => ({ label, sourceId: index === 2 ? null : 'S1' })))
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const reply = page.locator('.assistant-message')
  const links = reply.locator('a.scripture-reference')
  const status = reply.getByLabel('Gideon 1:1, unverified reference')
  const copy = page.getByRole('button', { name: /^Copy response/ })
  await expect(links).toHaveText(labels)
  await expect(status).toBeVisible()
  const controls = copy.or(links).or(status)
  const readBoxes = () => controls.evaluateAll(nodes => nodes.map(node => {
    const { left, top, right, bottom, height } = node.getBoundingClientRect()
    const owns = [left + 1, (left + right) / 2, right - 1].every(x =>
      [top + 1, bottom - 1].every(y => node.contains(document.elementFromPoint(x, y))))
    return { left, top, right, bottom, height, owns }
  }))
  await expect.poll(async () => (await readBoxes()).map(box => box.height)).toEqual([44, 44, 44, 44, 44, 44])
  const boxes = await readBoxes()
  console.log(`original paper/768 ${JSON.stringify(boxes)}`)
  for (const [index, box] of boxes.entries()) {
    expect(box.owns).toBe(true)
    for (const other of boxes.slice(index + 1)) {
      expect(box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top).toBe(true)
    }
  }
  await status.evaluate(node => node.addEventListener('click', () => node.setAttribute('data-audit-clicked', 'true'), { once: true }))
  const bounds = (await status.boundingBox())!
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + 1)
  await expect(status).toHaveAttribute('data-audit-clicked', 'true')
  await expect(links).toHaveText(labels)
  await copy.click()
  await expect(page.getByRole('status').filter({ hasText: 'Copied' })).toBeVisible()
  const clipboard = await page.evaluate(() => navigator.clipboard.readText())
  expect(clipboard).toBe(original)
  await copy.focus()
  await page.keyboard.press('Tab')
  await expect(links.first()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Study partner' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Expand study partner' })).toBeInViewport()
  mock.assertMocked()
})

const ordinaryLink = '[Read passage](https://example.invalid)'
const adjacentTargets = [ordinaryLink, 'Genesis 1:1', 'Gideon 1:1']

for (const theme of [...themes, 'eink'] as const) for (const order of ['above', 'below'] as const) {
  test(`${theme}: ordinary Markdown link ${order} adjacent citations keeps its own hit region`, async ({ page, context }) => {
    const lines = order === 'above' ? adjacentTargets : [...adjacentTargets].reverse()
    const mock = await openReply(page, context, theme, 320, lines.join('  \n'),
      [{ label: 'Genesis 1:1', sourceId: 'S1' }])
    const reply = page.locator('.assistant-message')
    const targets = reply.locator('a, .citation-status')
    const ordinary = reply.getByRole('link', { name: 'Read passage', exact: true })
    const citation = reply.getByRole('link', { name: 'Genesis 1:1', exact: true })
    const labels = ['Read passage', 'Genesis 1:1', 'Gideon 1:1 (unverified)']
    await expect(targets).toHaveText(order === 'above' ? labels : [...labels].reverse())
    await expect(ordinary).toHaveAttribute('href', 'https://example.invalid')
    await page.evaluate(() => document.fonts.ready.then(() => undefined))

    for (const width of [320, 390, 768, 1280]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 900 })
        await page.evaluate(() => new Promise<void>(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        }))
        const geometry = await reply.evaluate(node => {
          const selector = 'a, .citation-status'
          const paragraph = node.querySelector('p')!
          const control = paragraph.cloneNode(true) as HTMLElement
          for (const target of control.querySelectorAll(selector)) target.replaceWith(target.textContent ?? '')
          const paragraphHeight = paragraph.getBoundingClientRect().height
          paragraph.after(control)
          const controlHeight = control.getBoundingClientRect().height
          control.remove()

          const regions = [...paragraph.querySelectorAll(selector)].map(target => {
            const { left, right, top, bottom, height, width } = target.getBoundingClientRect()
            const x = (left + right) / 2
            const y = (top + bottom) / 2
            const range = document.createRange()
            range.selectNodeContents(target)
            const ink = range.getBoundingClientRect()
            const owns = (px: number, py: number) =>
              document.elementFromPoint(px, py)?.closest(selector) === target
            const ownsEdges = [left + 1, x, right - 1].every(px => owns(px, top + 1) && owns(px, bottom - 1))
            const overflows = owns(x, top - 1) || owns(x, bottom + 1)
            return { label: target.textContent, left, right, top, bottom, x, y, width, height,
              inkCenter: (ink.top + ink.bottom) / 2, ownsCenter: owns(x, y), ownsEdges, overflows }
          })
          return { paragraphHeight, controlHeight, lineHeight: parseFloat(getComputedStyle(paragraph).lineHeight),
            regions }
        })
        console.log(`adjacent ${theme}/${order}/${width} ${JSON.stringify(geometry)}`)
        expect.soft(geometry.lineHeight).toBeGreaterThanOrEqual(24)
        expect.soft(geometry.paragraphHeight).toBe(geometry.controlHeight)
        expect.soft(geometry.paragraphHeight).toBe(3 * geometry.lineHeight)

        for (const [index, region] of geometry.regions.entries()) {
          const label = region.label ?? ''
          if (label !== 'Read passage') {
            expect.soft(region.height, label).toBeGreaterThanOrEqual(24)
            expect.soft(region.width, label).toBeGreaterThanOrEqual(24)
          }
          expect.soft(region.ownsCenter, label).toBe(true)
          expect.soft(region.ownsEdges, label).toBe(true)
          expect.soft(region.overflows, label).toBe(false)
          for (const other of geometry.regions.slice(index + 1)) {
            const pair = `${label} and ${other.label}`
            expect.soft(region.right <= other.left || other.right <= region.left
              || region.bottom <= other.top || other.bottom <= region.top, pair).toBe(true)
            expect.soft(Math.hypot(region.x - other.x, region.y - other.y), pair).toBeGreaterThanOrEqual(24)
          }
          const next = geometry.regions[index + 1]
          if (next) expect.soft(next.inkCenter - region.inkCenter).toBe(geometry.lineHeight)
          await page.mouse.move(region.x, region.bottom - 1)
          expect.soft(await targets.nth(index).evaluate(target => target.matches(':hover')), label).toBe(true)
        }

        await page.getByRole('button', { name: /^Copy response/ }).focus()
        await page.keyboard.press('Tab')
        if (order === 'above') {
          await expect(ordinary).toBeFocused()
          await page.keyboard.press('Tab')
        }
        await expect(citation).toBeFocused()
        const focus = await citation.locator('.citation-label').evaluate(label => {
          const { outlineWidth, outlineOffset, outlineStyle } = getComputedStyle(label)
          const bounds = label.getBoundingClientRect()
          const outline = parseFloat(outlineWidth) + parseFloat(outlineOffset)
          let visible = bounds.left - outline >= 0 && bounds.right + outline <= innerWidth
            && bounds.top - outline >= 0 && bounds.bottom + outline <= innerHeight
          for (let parent = label.parentElement; parent; parent = parent.parentElement) {
            const clip = parent.getBoundingClientRect()
            const { overflowX, overflowY } = getComputedStyle(parent)
            if (overflowX !== 'visible') visible &&= bounds.left - outline >= clip.left && bounds.right + outline <= clip.right
            if (overflowY !== 'visible') visible &&= bounds.top - outline >= clip.top && bounds.bottom + outline <= clip.bottom
          }
          return { visible, outlineStyle, outlineWidth: parseFloat(outlineWidth) }
        })
        expect.soft(focus.visible).toBe(true)
        expect.soft(focus.outlineStyle).toBe('solid')
        expect.soft(focus.outlineWidth).toBeGreaterThanOrEqual(2)
        if (order === 'below') {
          await page.keyboard.press('Tab')
          await expect(ordinary).toBeFocused()
        }
      })
    }
    mock.assertMocked()
  })
}
