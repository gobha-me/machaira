import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import type { ReadingCursor } from '@machaira/scripture'
import { mockApp } from './fixtures/app'

const books = [
  { code: 'Matt', name: 'Matthew', chapters: 28 },
  { code: 'Mark', name: 'Mark', chapters: 16 },
  { code: 'Luke', name: 'Luke', chapters: 24 },
  { code: 'John', name: 'John', chapters: 21 }
].map(book => ({ ...book, section: 'nt' }))
const references = [
  { label: 'John 3:5', book: 'John', chapter: 3, verse: 5 },
  { label: 'John 3:12', book: 'John', chapter: 3, verse: 12 },
  { label: 'Mark 2:5', book: 'Mark', chapter: 2, verse: 5 },
  { label: 'Matthew 4:6', book: 'Matt', chapter: 4, verse: 6 }
]

async function start(page: Page, context: BrowserContext, width: number) {
  await page.setViewportSize({ width, height: 850 })
  const mock = await mockApp(context, 'paper')
  let saved: ReadingCursor | null = null
  const writes: ReadingCursor[] = []
  await page.route('**/api/me/reading-cursor', async route => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON() as ReadingCursor
      writes.push(saved)
    }
    await route.fulfill({ json: saved })
  })
  await page.route('**/api/modules/WEB/books', route => route.fulfill({ json: { books } }))
  await page.route('**/api/read/WEB/**', route => {
    const [, , , , book, chapter] = new URL(route.request().url()).pathname.split('/')
    const bookName = books.find(candidate => candidate.code === book)?.name
    return route.fulfill({ json: { module: 'WEB', book, bookName, chapter: Number(chapter),
      verses: Array.from({ length: 42 }, (_, index) => ({
        n: index + 1, text: 'This is a short line of reading text for the return exercise.',
        segments: [], notes: [], crossReferences: []
      })) } })
  })
  const summary = { id: 'return', title: 'References', createdAt: 100, updatedAt: 100 }
  await page.route('**/api/ai/provider', route => route.fulfill({ json: { available: true } }))
  await page.route('**/api/ai/conversations', route => route.fulfill({ json: { conversations: [summary] } }))
  await page.route('**/api/ai/conversations/return', route => route.fulfill({ json: { conversation: {
    ...summary, messages: [{ id: 'answer', role: 'assistant', status: 'complete', createdAt: 100,
      content: references.map(ref => ref.label).join('  \n'),
      citations: references.map(({ label }) => ({ label, sourceId: 'S1' })) }]
  } } }))
  await page.goto('/#/read/WEB/Luke/5/12')
  await expect(page.getByRole('heading', { name: 'Luke 5' })).toBeVisible()
  await expect.poll(() => saved).toMatchObject({ book: 'Luke', chapter: 5 })
  await page.getByRole('button', { name: 'Select verse 12', exact: true }).evaluate(verse =>
    verse.scrollIntoView({ block: 'center' }))
  return { mock, writes, saved: () => saved }
}

async function follow(page: Page, index: number) {
  const { label, book, chapter, verse } = references[index]!
  const citation = page.getByRole('link', { name: label, exact: true })
  if (!await citation.isVisible()) {
    const expand = page.getByRole('button', { name: 'Expand study partner', exact: true })
    if (await expand.isVisible()) await expand.click()
    else await page.getByRole('button', { name: 'Study partner', exact: true }).click()
  }
  await citation.click()
  await expect(page).toHaveURL(new RegExp(`/read/WEB/${book}/${chapter}/${verse}$`))
  await expect(page.getByRole('button', { name: 'Back to Luke 5:12', exact: true })).toBeVisible()
}

for (const width of [390, 1280]) {
  test(`${width}px retains one exact return place through four citations, Back and reload`, async ({ page, context }) => {
    const { mock, writes, saved } = await start(page, context, width)
    const scroller = page.locator('.read .body')
    const originalOffset = await scroller.evaluate(node => node.scrollTop)
    const pill = page.getByRole('button', { name: 'Back to Luke 5:12', exact: true })
    const stay = page.getByRole('button', { name: 'Stay here, dismiss return to Luke 5:12', exact: true })
    for (const [index, reference] of references.entries()) {
      await follow(page, index)
      const verse = page.locator(`.read [data-verse="${reference.verse}"]`)
      const geometry = await pill.evaluate((button, n) => {
        const strip = button.closest('.reader-return')!.getBoundingClientRect()
        const viewport = document.querySelector('.read .body')!.getBoundingClientRect()
        const column = document.querySelector('.read .reading')!.getBoundingClientRect()
        const target = document.querySelector(`.read [data-verse="${n}"]`)!.getBoundingClientRect()
        const pillBounds = button.getBoundingClientRect()
        const controls = button.parentElement!.getBoundingClientRect()
        const hit = document.elementFromPoint((pillBounds.left + pillBounds.right) / 2, (pillBounds.top + pillBounds.bottom) / 2)
        return { gap: viewport.top - strip.bottom, below: target.top - strip.bottom,
          insideLeft: pillBounds.left - column.left,
          reachable: button.contains(hit),
          centerDifference: Math.abs((controls.left + controls.right - column.left - column.right) / 2) }
      }, reference.verse)
      expect(geometry.gap).toBeGreaterThanOrEqual(0)
      expect(geometry.below).toBeGreaterThanOrEqual(0)
      expect(geometry.insideLeft).toBeGreaterThan(0)
      expect(geometry.reachable).toBe(true)
      expect(geometry.centerDifference).toBeLessThan(20)
      await expect(verse).toBeInViewport()
    }
    await page.goBack()
    await expect(page).toHaveURL(/\/Mark\/2\/5$/)
    await expect(page.getByRole('heading', { name: 'Mark 2' })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/John\/3\/12$/)
    await expect(page.getByRole('button', { name: 'Select verse 12', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.goBack()
    await expect(page).toHaveURL(/\/John\/3\/5$/)
    await expect(page.getByRole('button', { name: 'Select verse 5', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.reload()
    await expect(pill).toHaveText('← Back to Luke 5:12')
    await expect(page.getByRole('button', { name: 'Select verse 5', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(saved()).toMatchObject({ book: 'Luke', chapter: 5 })
    expect(writes).toHaveLength(1)
    await pill.focus()
    await page.keyboard.press('Tab')
    await expect(stay).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(pill).toBeFocused()
    await page.keyboard.press('Enter')
    const returned = page.locator('.read [data-verse="12"]')
    await expect(page.getByRole('heading', { name: 'Luke 5' })).toBeVisible()
    await expect(pill).toBeHidden()
    await expect(returned).toHaveAttribute('data-returned', '')
    await expect(returned).toBeInViewport()
    await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBe(originalOffset)
    await expect(page.getByRole('button', { name: 'Select verse 12', exact: true })).toBeFocused()
    await expect(returned).not.toHaveAttribute('data-returned')
    mock.assertMocked()
  })
}

for (const action of ['Stay here', 'scroll', 'next chapter', 'picker'] as const) {
  test(`${action} updates Continue reading and clears the anchor`, async ({ page, context }) => {
    const { mock, saved } = await start(page, context, 1280)
    const pill = page.getByRole('button', { name: 'Back to Luke 5:12', exact: true })
    const picker = page.locator('.topbar .pick').first()
    if (action === 'picker') {
      await picker.getByRole('button').first().click()
      await picker.getByRole('button', { name: '6', exact: true }).click()
      await expect.poll(() => saved()).toMatchObject({ book: 'Luke', chapter: 6 })
      await expect(page.locator('.reader-return')).toBeHidden()
    } else {
      await follow(page, 0)
    }
    if (action === 'Stay here') {
      await pill.focus()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Space')
    } else if (action === 'scroll') {
      const scroller = page.locator('.read .body')
      // Scripted positioning and citation landing leave the anchor in place.
      await scroller.evaluate(node => { node.scrollTop += 80 })
      await expect(pill).toBeVisible()
      await scroller.hover()
      await page.mouse.wheel(0, 760)
    } else if (action === 'next chapter') {
      await page.getByRole('navigation', { name: 'Chapter navigation above passage' })
        .getByRole('button', { name: 'Next chapter: John 4' }).click()
    }
    if (action !== 'picker') {
      await expect(pill).toBeHidden()
      await expect.poll(() => saved()).toMatchObject({ book: 'John', chapter: action === 'next chapter' ? 4 : 3 })
    }
    mock.assertMocked()
  })
}
