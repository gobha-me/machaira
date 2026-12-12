import { expect, test, type Page } from '@playwright/test'
import type { ChapterPayload } from '../../services/api'
import { mockApp } from './fixtures/app'
import { mark1, matthew1, matthew5 } from './fixtures/geneva-pages'

function chapter(book: string, bookName: string, number: number, verses: string[]): ChapterPayload {
  return {
    module: 'WEB', book, bookName, chapter: number,
    verses: verses.map((text, index) => ({ n: index + 1, text, segments: [], notes: [], crossReferences: [] }))
  }
}

const pageStatus = (page: Page) => page.getByRole('status').filter({ hasText: /Page \d+ of \d+$/ })
const viewport = (page: Page) => page.getByRole('region', { name: 'Reading page' })
const previous = (page: Page) => page.getByRole('button', { name: 'Previous page', exact: true })
const next = (page: Page) => page.getByRole('button', { name: 'Next page', exact: true })

async function openReading(page: Page) {
  const context = page.context()
  const mock = await mockApp(context, 'paper')
  await context.route('**/api/modules/WEB/books', route => route.fulfill({ json: { books: [
    { code: 'Matt', name: 'Matthew', section: 'nt', chapters: 5 },
    { code: 'Mark', name: 'Mark', section: 'nt', chapters: 16 }
  ] } }))
  for (const payload of [chapter('Matt', 'Matthew', 1, matthew1), chapter('Matt', 'Matthew', 5, matthew5), chapter('Mark', 'Mark', 1, mark1)]) {
    await context.route(`**/api/read/WEB/${payload.book}/${payload.chapter}`, route => route.fulfill({ json: payload }))
  }
  await page.goto('/#/settings')
  const mode = page.getByRole('combobox', { name: 'Reading mode' })
  await expect(mode).toHaveValue('scroll')
  const saved = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/api/me/preferences'))
  await mode.selectOption('pages')
  expect((await (await saved).json()).preferences.readingMode).toBe('pages')
  await page.goto('/#/read/WEB/Matt/5')
  await expect(pageStatus(page)).toContainText(/Page 1 of (?:[2-9]|[1-9]\d+)$/)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  return mock
}

async function pagePosition(page: Page) {
  const match = (await pageStatus(page).innerText()).match(/Page (\d+) of (\d+)/)!
  return { number: Number(match[1]), count: Number(match[2]) }
}

async function edgeTap(page: Page, side: 'left' | 'right') {
  const box = (await viewport(page).boundingBox())!
  await page.touchscreen.tap(box.x + box.width * (side === 'left' ? 0.07 : 0.93), box.y + box.height - 6)
}

async function visibleText(page: Page) {
  return viewport(page).evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const verses: number[] = []
    let clippedLines = 0
    for (const verse of element.querySelectorAll<HTMLElement>('[data-verse]')) {
      const range = document.createRange()
      range.selectNodeContents(verse.querySelector('[data-selection-text]')!)
      const lines = Array.from(range.getClientRects()).filter(rect => rect.right > bounds.left && rect.left < bounds.right &&
        rect.bottom > bounds.top && rect.top < bounds.bottom)
      if (lines.length) verses.push(Number(verse.dataset.verse))
      clippedLines += lines.filter(rect => rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1).length
    }
    return { verses, clippedLines, verticalOverflow: element.scrollHeight - element.clientHeight }
  })
}

test.use({ viewport: { width: 744, height: 1000 }, hasTouch: true, serviceWorkers: 'block' })

test('edge taps, every page key, screen-reader controls and book rollover', async ({ page }) => {
  const mock = await openReading(page)
  const { count } = await pagePosition(page)
  await edgeTap(page, 'right')
  await expect(pageStatus(page)).toContainText(`Page 2 of ${count}`)
  await edgeTap(page, 'left')
  await expect(pageStatus(page)).toContainText(`Page 1 of ${count}`)
  for (const [forward, backward] of [['PageDown', 'PageUp'], ['Space', 'Shift+Space'], ['ArrowRight', 'ArrowLeft'], ['ArrowDown', 'ArrowUp']]) {
    await viewport(page).press(forward!)
    await expect(pageStatus(page)).toContainText(`Page 2 of ${count}`)
    await viewport(page).press(backward!)
    await expect(pageStatus(page)).toContainText(`Page 1 of ${count}`)
  }
  for (let i = 0; i < count; i++) {
    expect(await visibleText(page)).toMatchObject({ clippedLines: 0, verticalOverflow: 0 })
    await next(page).press('Enter')
  }
  await expect(page.getByRole('heading', { name: 'Mark 1', exact: true })).toBeInViewport()
  await expect(pageStatus(page)).toContainText('Mark 1.')
  await expect(pageStatus(page)).toContainText(/Page 1 of (?:[2-9]|[1-9]\d+)$/)
  await previous(page).press('Enter')
  await expect(pageStatus(page)).toContainText(`Page ${count} of ${count}`)
  await expect.poll(async () => (await visibleText(page)).verses.at(-1)).toBe(48)
  mock.assertMocked()
})

test('rotation and typography changes keep the first visible verse and render whole lines', async ({ page }) => {
  const mock = await openReading(page)
  expect(await visibleText(page)).toMatchObject({ clippedLines: 0, verticalOverflow: 0 })
  await next(page).click()
  const anchor = (await visibleText(page)).verses[0]!
  expect(anchor).toBeGreaterThan(1)
  await page.setViewportSize({ width: 1000, height: 744 })
  await expect.poll(async () => (await visibleText(page)).verses).toContain(anchor)
  expect(await visibleText(page)).toMatchObject({ clippedLines: 0, verticalOverflow: 0 })
  await page.getByRole('button', { name: 'Text size', exact: true }).click()
  await edgeTap(page, 'right')
  await expect.poll(async () => (await visibleText(page)).verses).toContain(anchor)
  const resizedAnchor = (await visibleText(page)).verses[0]!
  await page.getByRole('button', { name: 'Text size', exact: true }).click()
  await page.getByRole('button', { name: 'Increase scripture text size' }).click()
  await expect.poll(async () => (await visibleText(page)).verses).toContain(resizedAnchor)
  expect(await visibleText(page)).toMatchObject({ clippedLines: 0, verticalOverflow: 0 })
  mock.assertMocked()
})

test('middle-third verse actions and inline editor coexist with paging at 320px', async ({ page }) => {
  const mock = await openReading(page)
  await page.setViewportSize({ width: 320, height: 740 })
  await expect.poll(async () => (await visibleText(page)).verticalOverflow).toBe(0)
  expect(await page.locator('.body').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  expect(await pageStatus(page).evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14)
  for (const control of [next(page), previous(page)]) {
    const box = (await control.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
  }
  await page.setViewportSize({ width: 744, height: 1000 })
  await next(page).click()
  const box = (await viewport(page).boundingBox())!
  const verse = await viewport(page).getByRole('button', { name: /^Select verse/ }).evaluateAll((buttons, bounds) =>
    buttons.find(button => {
      const rect = button.getBoundingClientRect()
      return rect.x > bounds.x + bounds.width / 3 && rect.right < bounds.x + 2 * bounds.width / 3 &&
        rect.y > bounds.y && rect.bottom < bounds.y + bounds.height
    })?.getAttribute('aria-label'), box)
  expect(verse).toBeTruthy()
  await page.getByRole('button', { name: verse!, exact: true }).tap()
  await expect(page.getByRole('complementary', { name: 'Passage tools' })).toBeVisible()
  await page.getByRole('complementary', { name: 'Passage tools' }).getByRole('button', { name: 'Note', exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'Note body' })
  await expect(editor).toBeFocused()
  await editor.press('Space')
  const before = await pagePosition(page)
  await viewport(page).press('PageDown')
  expect(await pagePosition(page)).toEqual(before)
  await edgeTap(page, 'right')
  expect(await pagePosition(page)).toEqual(before)
  mock.assertMocked()
})

test('page keys wait for the selected text popover to close', async ({ page }) => {
  const mock = await openReading(page)
  await viewport(page).focus()
  await viewport(page).locator('[data-selection-text]').first().evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
  })
  const actions = page.getByRole('group', { name: 'Selected text actions' })
  await expect(actions).toBeVisible()
  const before = await pagePosition(page)
  for (const key of ['PageDown', 'ArrowRight', 'Space']) {
    await page.keyboard.press(key)
    expect(await pagePosition(page)).toEqual(before)
    await expect(actions).toBeVisible()
  }
  await page.keyboard.press('Escape')
  await expect(actions).toBeHidden()
  await viewport(page).press('PageDown')
  await expect(pageStatus(page)).toContainText(`Page 2 of ${before.count}`)
  mock.assertMocked()
})

test('page keys wait for desktop connections to close', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const mock = await openReading(page)
  await viewport(page).getByRole('button', { name: /^Select verse 1$/ }).click()
  const connections = page.getByRole('button', { name: 'Close connections' })
  await expect(connections).toBeVisible()
  const before = await pagePosition(page)
  await viewport(page).press('PageDown')
  expect(await pagePosition(page)).toEqual(before)
  await connections.click()
  await viewport(page).press('PageDown')
  await expect(pageStatus(page)).toContainText(`Page 2 of ${before.count}`)
  mock.assertMocked()
})

test('page keys wait for desktop word study to close', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const mock = await openReading(page)
  await viewport(page).getByRole('button', { name: 'Select verse 1', exact: true }).press('Shift+F10')
  await page.getByRole('toolbar', { name: 'Passage actions' }).getByRole('button', { name: 'Word study' }).click()
  await page.getByRole('button', { name: 'Close connections' }).click()
  const study = page.getByRole('complementary', { name: 'Passage tools' }).locator('.word-card')
    .filter({ hasText: 'No Strong’s tags were returned' })
  await expect(study).toBeVisible()
  const before = await pagePosition(page)
  await viewport(page).press('PageDown')
  expect(await pagePosition(page)).toEqual(before)
  await study.getByRole('button').click()
  await viewport(page).press('PageDown')
  await expect(pageStatus(page)).toContainText(`Page 2 of ${before.count}`)
  mock.assertMocked()
})

test('edge taps and page keys wait for an existing note edit to finish', async ({ page }) => {
  await page.route('**/api/notes', route => route.fulfill({ json: { notes: [{
    id: 'audit-note', title: 'Reading note', body: 'An existing note.', tags: [],
    refs: ['Matthew 5:1'], createdAt: 1760000000000, updatedAt: 1760000000000
  }] } }))
  const mock = await openReading(page)
  await page.getByRole('button', { name: 'Show 1 notes on verse 1' }).click()
  await page.getByRole('button', { name: 'Edit note', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Edit note body' })).toBeVisible()
  const before = await pagePosition(page)
  await viewport(page).press('PageDown')
  expect(await pagePosition(page)).toEqual(before)
  await edgeTap(page, 'right')
  expect(await pagePosition(page)).toEqual(before)
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await viewport(page).press('PageDown')
  await expect(pageStatus(page)).toContainText(`Page 2 of ${before.count}`)
  mock.assertMocked()
})

test('read-aloud turns instantly to the spoken verse and scroll mode can be restored', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(speechSynthesis, 'speak', {
      value: (utterance: SpeechSynthesisUtterance) => {
        Object.defineProperty(window, 'testSpeech', { configurable: true, value: utterance })
        utterance.onstart?.(new Event('start') as SpeechSynthesisEvent)
      }
    })
  })
  const mock = await openReading(page)
  await page.getByRole('button', { name: 'Listen', exact: true }).click()
  await expect(page.locator('.verse.is-reading')).toHaveAttribute('data-verse', '1')
  const first = await pagePosition(page)
  while ((await pagePosition(page)).number === first.number) {
    const before = await page.locator('.verse.is-reading').getAttribute('data-verse')
    expect(Number(before)).toBeLessThan(48)
    await page.evaluate(() => {
      const speech = (window as Window & { testSpeech?: SpeechSynthesisUtterance }).testSpeech!
      speech.onend?.(new Event('end') as SpeechSynthesisEvent)
    })
    await expect(page.locator('.verse.is-reading')).not.toHaveAttribute('data-verse', before!)
  }
  const spoken = Number(await page.locator('.verse.is-reading').getAttribute('data-verse'))
  expect((await visibleText(page)).verses).toContain(spoken)
  expect(await viewport(page).evaluate(el => getComputedStyle(el).scrollBehavior)).toBe('auto')
  await page.goto('/#/settings')
  const mode = page.getByRole('combobox', { name: 'Reading mode' })
  await expect(mode).toHaveValue('pages')
  const saved = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/api/me/preferences'))
  await mode.selectOption('scroll')
  await saved
  await page.goto('/#/read/WEB/Matt/5')
  await expect(page.getByRole('heading', { name: 'Matthew 5', exact: true })).toBeVisible()
  await expect(pageStatus(page)).toHaveCount(0)
  await expect.poll(() => page.locator('.body').evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
  mock.assertMocked()
})
