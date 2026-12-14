import { expect, test } from '@playwright/test'
import { mockApp } from './fixtures/app'

for (const width of [320, 390]) {
  test(`Study partner citations have separate 44px targets at ${width}px`, async ({ page, context }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width, height: 800 })
    const mock = await mockApp(context, 'paper')
    const summary = { id: 'saved', title: 'Genesis', createdAt: 100, updatedAt: 100 }
    const labels = ['Genesis 1:1', 'Genesis 1:2', 'Genesis 1:3', 'Gen 1']
    const message = {
      id: 'answer', role: 'assistant', status: 'complete', createdAt: 100,
      content: labels.slice(0, 3).join(', ') + ', Gideon 1:1 and Gen 1.',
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
    const links = reply.locator('a.scripture-reference')
    await expect(links).toHaveText(labels)
    await expect(reply).toContainText('(not from sources)')
    await expect(links.locator('.citation-book[aria-hidden="true"]')).toHaveCount(labels.length)
    for (const link of await links.all()) {
      await expect(link).toHaveCSS('text-decoration-line', 'underline')
      await expect(link).toHaveCSS('text-decoration-style', 'solid')
      await expect(link).toHaveCSS('min-width', '44px')
    }
    const invalid = reply.getByLabel('Gideon 1:1, unverified reference')
    await expect(invalid).toHaveText('Gideon 1:1 (unverified)')
    const boxes = await links.or(invalid).evaluateAll(nodes => nodes.map(node => {
      const { left, right, top, bottom, height } = node.getBoundingClientRect()
      const hitsCitation = [top + 1, bottom - 1].every(y => {
        const hit = document.elementFromPoint((left + right) / 2, y)
        return node.matches('a') ? hit?.closest('a') === node : node.contains(hit) && !hit?.closest('a')
      })
      return { left, right, top, bottom, height, hitsCitation }
    }))
    expect(boxes).toHaveLength(labels.length + 1)
    for (const [index, box] of boxes.entries()) {
      expect(box.right - box.left).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.hitsCitation).toBe(true)
      for (const other of boxes.slice(index + 1)) {
        expect(box.right <= other.left || box.bottom <= other.top).toBe(true)
      }
    }
    mock.assertMocked()
  })
}
