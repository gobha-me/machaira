import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApp } from './app'

export const variantThemes = ['paper', 'ink'] as const
export const zoomViewport = { width: 640, height: 360 }
const reader = 'read/WEB/Gen/1'

type Capture = (state: string, ready: Locator) => Promise<void>
interface Journey {
  name: string
  route: string
  visit: (page: Page, capture: Capture) => Promise<void>
}

export const variantJourneys: Journey[] = [
  {
    name: 'reader chapter and pickers', route: reader,
    async visit(page, capture) {
      await expect(page.locator('.verse')).toHaveCount(3)
      await capture('reader chapter', page.getByRole('heading', { name: 'Genesis 1', exact: true }))
      for (const [id, state, ready] of [
        ['reader-book-picker', 'book picker', '.chapter-cell.active'],
        ['reader-translation-picker', 'translation picker', '.trans-item'],
        ['reader-text-size', 'text size picker', '#reader-text-size button:first-child']
      ] as const) {
        const trigger = page.locator(`[aria-controls="${id}"]`)
        await trigger.press('Enter')
        await capture(state, page.locator(ready).first())
        if (id === 'reader-book-picker') {
          if (!await page.locator(ready).isVisible()) await trigger.press('Enter')
          await page.locator(ready).hover()
          await capture('active chapter hover', page.locator('.chapter-cell.active:hover'))
        }
        await page.keyboard.press('Escape')
        await expect(page.locator(`#${id}`)).toBeHidden()
      }
    }
  },
  {
    name: 'passage tools and connections', route: reader,
    async visit(page, capture) {
      await page.getByRole('button', { name: 'Tools', exact: true }).click()
      await capture('passage tools drawer', page.getByRole('button', { name: 'Close passage tools' }))
      await page.getByRole('button', { name: 'Close passage tools' }).press('Enter')
      const verse = page.getByRole('button', { name: 'Select verse 1', exact: true })
      await verse.press('Shift+F10')
      const actions = page.getByRole('toolbar', { name: 'Passage actions' })
      await capture('passage actions', actions)
      await actions.getByRole('button', { name: 'Connections', exact: true }).press('Enter')
      const connections = page.locator('.connections-panel')
      await expect(connections).toContainText('Genesis 1:3')
      await capture('connections', connections)
    }
  },
  ...([
    ['Word study', 'word study card', '.word-card-state'],
    ['Compare', 'compare card', '.cp-verse'],
    ['Commentary', 'commentary card', '.commentary-panel'],
    ['Note', 'note composer', '[aria-label="Note body"]']
  ] as const).map(([action, name, selector]): Journey => ({
    name, route: reader,
    async visit(page, capture) {
      await page.getByRole('button', { name: 'Select verse 1', exact: true }).press('Shift+F10')
      await page.getByRole('toolbar', { name: 'Passage actions' }).getByRole('button', { name: action, exact: true }).press('Enter')
      await capture(name, page.locator(selector).first())
    }
  })),
  {
    name: 'study partner', route: reader,
    async visit(page, capture) {
      await page.getByRole('button', { name: 'Study partner', exact: true }).click()
      await capture('study partner', page.locator('#study-partner-title'))
      await page.getByRole('button', { name: 'History', exact: true }).click()
      await capture('study partner history', page.getByRole('menu', { name: 'Conversation history' }))
    }
  },
  {
    name: 'settings', route: 'settings',
    async visit(page, capture) {
      await capture('settings', page.getByRole('group', { name: 'Accent', exact: true }))
    }
  },
  {
    name: 'library and details', route: 'library',
    async visit(page, capture) {
      const cards = page.locator('.source-card')
      await expect(cards).toHaveCount(3)
      await capture('library', page.getByRole('heading', { name: 'Build your study corpus', exact: true }))
      await page.locator('button.health').click()
      await capture('library repository health', page.locator('.health-detail'))
      await page.locator('button.health').click()
      for (const [name, state] of [
        ['King James Version', 'library available details'],
        ['Book of Enoch', 'library installed details']
      ]) {
        await cards.filter({ hasText: name }).getByRole('button', { name: 'Details' }).click()
        await capture(state, page.getByRole('dialog').getByRole('heading', { name, exact: true }))
        await page.getByRole('button', { name: 'Close details' }).click()
      }
    }
  },
  {
    name: 'search meaning and general book', route: 'search',
    async visit(page, capture) {
      const query = page.getByRole('textbox', { name: 'Search words or phrases' })
      await capture('search resting', query)
      await query.fill('light')
      await query.press('Enter')
      await expect(page.locator('.count')).toContainText('Showing 2 results')
      await page.getByRole('button', { name: 'By meaning', exact: true }).click()
      const results = page.locator('.count')
      await expect(results).toContainText('top 50 corpus matches')
      await expect(page.locator('.status[role="status"]')).toContainText('Fixture rebuild failed.')
      await capture('search meaning', results)
      await page.locator('.result').filter({ hasText: 'Enoch chapter 1' }).click()
      await capture('general book reader', page.getByRole('heading', { name: 'Enoch chapter 1', exact: true }))
    }
  }
]

export async function visitVariant(page: Page, theme: typeof variantThemes[number], journey: Journey,
  check: (state: string) => Promise<void>) {
  const mock = await mockApp(page.context(), theme)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/#/' + journey.route)
  await journey.visit(page, (state, ready) => test.step(state, async () => {
    await expect(ready).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(page.locator('.feature-error')).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await check(state)
  }))
  mock.assertMocked()
  expect([...mock.blocked], 'Blocked hosts').toEqual([])
  expect(errors, 'Uncaught app errors').toEqual([])
}
