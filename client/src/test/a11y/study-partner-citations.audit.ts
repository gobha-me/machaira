import { expect, test } from '@playwright/test'
import { mockApp, themes, widths } from './fixtures/app'

for (const theme of [...themes, 'eink'] as const) for (const width of widths) {
  test(`${theme} Study partner citations have separate 24px targets at ${width}px`, async ({ page, context }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width, height: 800 })
    const mock = await mockApp(context, theme)
    const summary = { id: 'saved', title: 'Genesis', createdAt: 100, updatedAt: 100 }
    const labels = ['Genesis 1:1', 'Genesis 1:2', 'Genesis 1:3', 'Gen 1']
    // Offset the long first label above two short ones. Greedy placement
    // in DOM order pushes the next target past the end of its label.
    const dense = Array.from({ length: 10 }, (_, i) => [i === 1 ? 'Gen 1' : labels[i % 2], 'Gen 1'])
    const message = {
      id: 'answer', role: 'assistant', status: 'complete', createdAt: 100,
      content: ['Plain text', ...labels.slice(0, 3)].join('  \n') + ', Gideon 1:1 and Gen 1.\n\n' + 'xx ' + dense.map(row => row.join(', ')).join('  \n'),
      citations: labels.map((label, index) => ({ label, sourceId: index === 2 ? null : 'S1' }))
    }
    await page.route('**/api/ai/provider', route => route.fulfill({
      json: { provider: { kind: 'local', model: 'test', hasApiKey: false } }
    }))
    await page.route('**/api/ai/conversations', route => route.fulfill({ json: { conversations: [summary] } }))
    await page.route('**/api/ai/conversations/saved', route => route.fulfill({
      json: { conversation: { ...summary, messages: [message] } }
    }))
    await page.goto('/#/read/WEB/Gen/1')
    await expect(page.getByRole('heading', { name: 'Genesis 1' })).toBeVisible()
    await page.getByRole('button', { name: 'Study partner', exact: true }).click()
    const reply = page.locator('.assistant-message')
    const links = reply.locator('p').first().locator('a.scripture-reference')
    await expect(links).toHaveText(labels)
    await expect(reply).toContainText('(not from sources)')
    await expect(links.locator('.citation-book[aria-hidden="true"]')).toHaveCount(labels.length)
    await page.locator('.copy-response').focus()
    for (const link of await links.all()) {
      await expect(link).toHaveCSS('text-decoration-line', 'underline')
      await expect(link).toHaveCSS('text-decoration-style', 'solid')
      await page.keyboard.press('Tab')
      await expect(link).toBeFocused()
      await expect(link).toHaveCSS('outline-style', 'solid')
      expect(await link.evaluate(node => {
        const css = getComputedStyle(node)
        const ring = parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset)
        const box = node.getBoundingClientRect()
        const panel = node.closest('.partner-body')!.getBoundingClientRect()
        return ring >= 2 && box.top - ring >= panel.top && box.bottom + ring <= panel.bottom &&
          box.left - ring >= panel.left && box.right + ring <= panel.right
      })).toBe(true)
    }
    const invalid = reply.getByLabel('Gideon 1:1, unverified reference')
    await expect(invalid).toHaveText('Gideon 1:1 (unverified)')
    const status = await invalid.evaluate(node => Array.from(node.getClientRects(), box => ({
      width: box.width, height: box.height,
      owned: [box.left + box.width / 2, box.right - 2].every(x =>
        [box.top + 1, box.bottom - 1].every(y => {
          const hit = document.elementFromPoint(x, y)
          return node.contains(hit) && !hit?.closest('a')
        }))
    })))
    expect(status.length).toBeGreaterThan(0)
    for (const box of status) {
      expect(box.owned).toBe(true)
      if (width <= 768) {
        expect(box.width).toBeGreaterThanOrEqual(44)
        expect(box.height).toBeGreaterThanOrEqual(44)
      }
    }
    await expect(reply.locator('p').first()).toHaveCSS('line-height', '20.8px')
    const boxes = await links.evaluateAll(nodes => nodes.map(node => {
      const { left, right, top, height } = node.getBoundingClientRect()
      const target = getComputedStyle(node, '::before')
      // Sample actual pointer ownership, including the transparent extension.
      const hits = []
      for (let y = Math.floor(top) - 24; y < top + height + 24; y++) {
        if (document.elementFromPoint((left + right) / 2, y)?.closest('a') === node) hits.push(y)
      }
      return { top, targetHeight: parseFloat(target.height), hits }
    }))
    for (const box of boxes) {
      expect(box.targetHeight).toBeGreaterThanOrEqual(24)
      expect(box.hits.length).toBeGreaterThanOrEqual(24)
      expect(box.hits.at(-1)! - box.hits[0] + 1).toBe(box.hits.length)
    }
    // Hard breaks put the first three citations directly above one another.
    for (const index of [1, 2]) {
      const previous = boxes[index - 1]
      const current = boxes[index]
      expect(current.top - previous.top).toBeCloseTo(20.8, 1)
      const centre = (hits: number[]) => (hits[0] + hits.at(-1)!) / 2
      expect(centre(current.hits) - centre(previous.hits)).toBeGreaterThanOrEqual(24)
    }
    const stack = reply.locator('p').last().locator('a.scripture-reference')
    await expect(stack).toHaveText(dense.flat())
    // Even a long stack must leave every label clickable at its own centre.
    const targets = await stack.evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect()
      const css = getComputedStyle(node, '::before')
      const width = parseFloat(css.width)
      const height = parseFloat(css.height)
      const x = box.left + parseFloat(css.left) + width / 2
      const y = box.top + parseFloat(css.top) + height / 2
      const owns = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('a') === node
      return {
        x, y, width, height,
        inside: x - width / 2 >= box.left && x + width / 2 <= box.right,
        clickable: owns(box.left + box.width / 2, box.top + box.height / 2) &&
          [x - 11, x, x + 11].every(px => owns(px, y - 11) && owns(px, y + 11))
      }
    }))
    for (const [i, target] of targets.entries()) {
      expect(target.inside).toBe(true)
      if (i >= 2) expect(target.y - targets[i - 2].y).toBeCloseTo(20.8, 1)
      if (i % 2 === 1) expect(target.y).toBe(targets[i - 1].y)
      expect(target.clickable).toBe(true)
      expect(target.width).toBeGreaterThanOrEqual(24)
      expect(target.height).toBeGreaterThanOrEqual(24)
      for (const prior of targets.slice(0, i)) {
        expect(Math.abs(target.x - prior.x) >= (target.width + prior.width) / 2 ||
          Math.abs(target.y - prior.y) >= (target.height + prior.height) / 2).toBe(true)
      }
    }
    // Simulate a font swap changing only the width of the leading text.
    const reflow = await stack.first().evaluate(node => {
      const root = node.closest('.markdown-content')!
      const before = root.getBoundingClientRect()
      const oldLeft = getComputedStyle(node, '::before').left
      node.previousSibling!.textContent = 'x '
      document.fonts.dispatchEvent(new Event('loadingdone'))
      const after = root.getBoundingClientRect()
      return {
        sameSize: before.width === after.width && before.height === after.height,
        moved: oldLeft !== getComputedStyle(node, '::before').left
      }
    })
    expect(reflow).toEqual({ sameSize: true, moved: true })
    mock.assertMocked()
  })
}
