import { expect, test, type Page } from '@playwright/test'
import type { ChatMessage } from '../../services/api'
import { mockApp } from './fixtures/app'

const chapters = [2, 3, 4, 5]
const label = (chapter: number) => `Genesis ${chapter}:22`
const question = 'How do these passages relate?'
const followUp = 'An unsent follow-up'

async function openPartner(page: Page, width: number, fromBody = false) {
  await page.setViewportSize({ width, height: 800 })
  const mock = await mockApp(page.context(), 'paper')
  const summary = { id: 'saved', title: 'Genesis discussion', createdAt: 100, updatedAt: 100 }
  const completed = { status: 'completed', passage: null, error: null, createdAt: 100, updatedAt: 100 } as const
  const messages: ChatMessage[] = [
    { ...completed, id: 'question', role: 'user', replyToMessageId: null, content: question },
    {
      ...completed, id: 'answer', role: 'assistant', replyToMessageId: 'question',
      content: 'Compare ' + chapters.map(label).join(', ') + '.\n\n' + 'A paragraph of saved conversation.\n\n'.repeat(45),
      citations: chapters.map(chapter => ({ label: label(chapter), sourceId: 'S1' }))
    }
  ]
  await page.route('**/api/ai/provider', route => route.fulfill({
    json: { available: true }
  }))
  await page.route('**/api/ai/conversations', route => route.fulfill({ json: { conversations: [summary] } }))
  await page.route('**/api/ai/conversations/saved', route => route.fulfill({
    json: { conversation: { ...summary, messages } }
  }))
  await page.route(/\/api\/read\/WEB\/Gen\/[2-5]$/, route => {
    const chapter = Number(new URL(route.request().url()).pathname.split('/').pop())
    const verses = Array.from({ length: 30 }, (_, index) => ({
      n: index + 1, text: `Synthetic chapter ${chapter}, verse ${index + 1}. `.repeat(6),
      notes: [], segments: [], crossReferences: []
    }))
    return route.fulfill({ json: { module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter, verses } })
  })
  await page.goto('/#/read/WEB/Gen/1')
  await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
  const opener = page.locator('.global-toolbar').getByRole('button', { name: 'Study partner', exact: true })
  if (fromBody) {
    await expect(page.locator('body')).toBeFocused()
    await page.keyboard.press('Control+Shift+Y')
  } else await opener.click()
  const partner = page.locator('#study-partner')
  const draft = partner.getByRole('textbox', { name: 'Ask the study partner' })
  await draft.fill(followUp)
  await expect(partner.getByRole('link', { name: label(chapters.at(-1)!) })).toBeVisible()
  const conversation = partner.locator('.partner-body')
  const scroll = () => conversation.evaluate(body => body.scrollTop)
  await conversation.evaluate(body => { body.scrollTop = 35 })
  const scrollTop = await scroll()
  expect(scrollTop).toBeGreaterThan(0)
  return { mock, opener, partner, draft, conversation, scroll, scrollTop }
}

async function expectPassage(page: Page, chapter: number) {
  await expect(page).toHaveURL(new RegExp(`#/read/WEB/Gen/${chapter}/22$`))
  await expect(page.getByRole('heading', { name: `Genesis ${chapter}`, exact: true })).toBeVisible()
  const verse = page.getByRole('button', { name: 'Select verse 22', exact: true })
  await expect(verse).toHaveAttribute('aria-pressed', 'true')
  await expect(verse).toBeInViewport()
  return verse
}

test('four Reader citations preserve the desktop conversation, draft, scroll and focus', async ({ page }) => {
  const { mock, opener, partner, draft, conversation, scroll, scrollTop } = await openPartner(page, 1280)
  for (const chapter of chapters) {
    const link = partner.getByRole('link', { name: label(chapter) })
    if (chapter === chapters[0]) await link.press('Enter')
    else await link.click()
    await expectPassage(page, chapter)
    await expect(opener).toHaveAttribute('aria-expanded', 'true')
    await expect(link).toBeFocused()
    await expect(conversation).toContainText(question)
    await expect(draft).toHaveValue(followUp)
    expect(await scroll()).toBe(scrollTop)
  }
  await partner.getByRole('button', { name: 'Close study partner' }).click()
  await expect(partner).toHaveCount(0)
  await expect(opener).toBeFocused()
  mock.assertMocked()
})

test('390px peek controls take Tab alongside Passage tools and yield to More', async ({ page }) => {
  const { mock, opener, partner } = await openPartner(page, 390)
  await partner.getByRole('link', { name: label(2) }).press('Enter')
  await expectPassage(page, 2)
  const expand = partner.getByRole('button', { name: 'Expand study partner' })
  const close = partner.getByRole('button', { name: 'Close study partner' })
  const tools = page.getByRole('complementary', { name: 'Passage tools' })
  const toolsClose = tools.getByRole('button', { name: 'Close passage tools' })
  const more = page.getByRole('button', { name: 'More', exact: true })
  await expect(tools).toBeHidden()
  await expect(expand).toBeFocused()
  await page.getByRole('button', { name: 'Tools', exact: true }).click()
  await expect(toolsClose).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(expand).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(expand).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(toolsClose).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(close).toBeFocused()

  await more.click()
  const dialog = page.getByRole('dialog', { name: 'More', exact: true })
  await expect(dialog).toHaveAttribute('aria-modal', 'true')
  await expect(partner.locator('xpath=..')).toHaveAttribute('inert', '')
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    await expect(dialog.locator(':focus')).toHaveCount(1)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(more).toBeFocused()
  await expect(tools).toBeVisible()
  await expect(close).toBeVisible()
  await page.keyboard.press('Shift+Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(partner).toHaveCount(0)
  await expect(opener).toBeFocused()
  await expect(tools).toBeVisible()
  mock.assertMocked()
})

test.describe('390px touch', () => {
  test.use({ hasTouch: true })

  for (const closeFrom of ['peek', 'expanded']) {
    test(`closing from ${closeFrom} restores toolbar focus when opened from body`, async ({ page }) => {
      const { mock, opener, partner } = await openPartner(page, 390, true)
      const link = partner.getByRole('link', { name: label(2) })
      await link.tap()
      await expectPassage(page, 2)
      const expand = partner.getByRole('button', { name: 'Expand study partner' })
      await expect(expand).toBeFocused()
      if (closeFrom === 'expanded') {
        await expand.tap()
        await expect(link).toBeFocused()
      }
      await partner.getByRole('button', { name: 'Close study partner' }).tap()
      await expect(partner).toHaveCount(0)
      await expect(opener).toHaveAttribute('aria-expanded', 'false')
      await expect(opener).toBeFocused()
      mock.assertMocked()
    })
  }

  test('four Reader citations leave a visible peek that expands with one swipe or tap', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Native emulated swipe uses Chromium CDP')
    const { mock, opener, partner, draft, conversation, scroll, scrollTop } = await openPartner(page, 390)
    const dialog = page.getByRole('dialog', { name: 'Study partner' })
    const expand = partner.getByRole('button', { name: 'Expand study partner' })
    const app = page.locator('#app')
    const touch = await page.context().newCDPSession(page)
    for (const chapter of chapters) {
      const link = partner.getByRole('link', { name: label(chapter) })
      await expect(dialog).toBeVisible()
      await expect(app).toHaveAttribute('inert', '')
      if (chapter === chapters[2]) {
        await link.evaluate(anchor => anchor.addEventListener('touchend', event => {
          if (event.isTrusted) document.body.dataset.citationTouch = 'delivered'
        }, { once: true }))
      }
      await link.tap()
      const verse = await expectPassage(page, chapter)
      if (chapter === chapters[2]) {
        await expect(page.locator('body')).toHaveAttribute('data-citation-touch', 'delivered')
      }
      await expect(dialog).toHaveCount(0)
      await expect(opener).toHaveAttribute('aria-expanded', 'true')
      await expect(expand).toBeInViewport()
      await expect(expand).toBeFocused()
      await expect(app).not.toHaveAttribute('inert', '')
      await expect(conversation).toBeHidden()
      const bounds = (await partner.boundingBox())!
      expect(bounds.height).toBeGreaterThanOrEqual(44)
      expect(bounds.height).toBeLessThan(120)
      const target = (await verse.boundingBox())!
      expect(target.y + target.height).toBeLessThanOrEqual(bounds.y)
      if (chapter === chapters[1]) {
        await expand.evaluate(button => {
          for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
            button.addEventListener(type, event => {
              if (event.isTrusted) document.body.dataset.partnerSwipe =
                [document.body.dataset.partnerSwipe, event.type].filter(Boolean).join(',')
            })
          }
        })
        const handle = (await expand.boundingBox())!
        const x = Math.round(handle.x + handle.width / 2)
        const y = Math.round(handle.y + handle.height / 2)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 65 }] })
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await expect(page.locator('body')).toHaveAttribute('data-partner-swipe', 'touchstart,touchmove,touchend')
      } else {
        await expand.tap()
      }
      await expect(dialog).toBeVisible()
      await expect(app).toHaveAttribute('inert', '')
      await expect(link).toBeFocused()
      await expect(conversation).toContainText(question)
      await expect(draft).toHaveValue(followUp)
      expect(await scroll()).toBe(scrollTop)
    }
    await touch.detach()
    await partner.getByRole('link', { name: label(chapters[0]) }).tap()
    await expect(expand).toBeInViewport()
    await partner.getByRole('button', { name: 'Close study partner' }).tap()
    await expect(partner).toHaveCount(0)
    await expect(opener).toHaveAttribute('aria-expanded', 'false')
    await expect(opener).toBeFocused()
    await expect(app).not.toHaveAttribute('inert', '')
    mock.assertMocked()
  })
})
