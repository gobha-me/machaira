import { expect, test, type Locator, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { mockApp } from './fixtures/app'

async function target(control: Locator) {
  await expect(control).toBeVisible()
  const box = await control.boundingBox()
  expect(box!.width).toBeGreaterThanOrEqual(44)
  expect(box!.height).toBeGreaterThanOrEqual(44)
}

async function enableSimple(page: Page) {
  await page.goto('/#/settings')
  const simple = page.getByRole('switch', { name: 'Simple mode', exact: true })
  await expect(simple).toHaveAttribute('aria-checked', 'false')
  await target(simple)
  await expect(simple).toBeInViewport()
  const saved = page.waitForResponse(response => response.url().includes('/api/me/preferences') && response.request().method() === 'PUT')
  await simple.click()
  await expect(simple).toHaveAttribute('aria-checked', 'true')
  expect((await (await saved).json()).preferences.simpleMode).toBe(true)
}

async function checkNav(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(nav.getByRole('button')).toHaveText(['Read', 'Listen', 'Notes'])
  for (const name of ['Read', 'Listen', 'Notes']) await target(nav.getByRole('button', { name, exact: true }))
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  await expect(settings).toHaveCount(1)
  await target(settings)
  await expect(settings.locator('svg')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Study partner', exact: true })).toHaveCount(0)
}

for (const width of [320, 1280]) {
  test(`simple mode navigation, one-tap reading and direct routes at ${width}px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, width === 320 ? 'cream' : 'paper', false, width === 320 ? { readerFont: 'atkinson' } : {})
      await context.route('**/api/read/WEB/Gen/2', route => route.fulfill({ json: {
        module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 2,
        verses: [{ n: 1, text: 'The heavens, the earth, and all their vast array were finished.', segments: [], notes: [], crossReferences: [] }]
      } }))
      const page = await context.newPage()
      await enableSimple(page)
      await checkNav(page)
      await page.reload()
      await checkNav(page)
      await expect(page.getByRole('switch', { name: 'Simple mode', exact: true })).toHaveAttribute('aria-checked', 'true')
      const today = page.getByRole('button', { name: "Today's reading", exact: true })
      await target(today)
      await today.click()
      await expect(page.getByText('No reading plan is set.', { exact: false })).toBeVisible()
      await page.goto('/#/plan')
      await expect(page.getByRole('heading', { name: 'Bible in a year' })).toBeVisible()
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('switch', { name: 'Bible in a year' }).click()
      await page.goto('/#/read/WEB/Gen/2')
      await expect(page.getByRole('heading', { name: 'Genesis 2', exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Notes', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible()
      await expect(page.getByText('Connections', { exact: true })).toHaveCount(0)
      await expect(page.getByText('Creation reflection', { exact: true }).first()).toBeVisible()
      await today.click()
      await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
      await expect(page).toHaveURL(/#\/read\/WEB\/Gen\/1/)
      await expect(page.getByRole('button', { name: 'Tools', exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Study this chapter' })).toHaveCount(0)
      for (const control of await page.locator('.simple-read .topbar button, .simple-read .chapter-step').all()) await target(control)
      await page.locator('[aria-controls="reader-book-picker"]').click()
      await target(page.getByRole('button', { name: 'Genesis', exact: true }))
      await target(page.locator('.chapter-cell').first())
      await page.locator('[aria-controls="reader-book-picker"]').click()
      await page.locator('[aria-controls="reader-translation-picker"]').click()
      await target(page.locator('.trans-item').first())
      await expect(page.getByRole('button', { name: 'Compare translations side by side', exact: false })).toHaveCount(0)
      await page.locator('[aria-controls="reader-translation-picker"]').click()
      await page.getByRole('button', { name: 'Text size', exact: true }).click()
      await target(page.getByRole('button', { name: 'Decrease scripture text size' }))
      await target(page.getByRole('button', { name: 'Increase scripture text size' }))
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+Shift+Y')
      await page.keyboard.press('Control+k')
      await expect(page).toHaveURL(/#\/read\/WEB\/Gen\/1/)
      await expect(page.locator('#study-partner')).toHaveCount(0)
      await page.getByRole('button', { name: 'Select verse 1', exact: true }).press('Shift+F10')
      const actions = page.getByRole('toolbar', { name: 'Passage actions' })
      await target(actions.getByRole('button', { name: 'Note', exact: true }))
      for (const name of ['Word study', 'Compare', 'Commentary', 'Connections']) await expect(actions.getByRole('button', { name })).toHaveCount(0)
      await page.keyboard.press('Escape')
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
      expect(axe.violations).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      for (const route of ['study', 'search', 'library', 'map', 'plan', 'books/Enoch', 'settings']) {
        await page.goto('/#/' + route)
        await expect(page).toHaveURL(new RegExp('#/' + route + '$'))
        const back = page.getByRole('button', { name: 'Back to Read', exact: true })
        await target(back)
        await back.click()
        await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
      }
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('switch', { name: 'Simple mode', exact: true }).click()
      await expect(page.getByRole('switch', { name: 'Simple mode', exact: true })).toHaveAttribute('aria-checked', 'false')
      await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Study', exact: true })).toBeVisible()
      mock.assertMocked()
    } finally { await context.close() }
  })
}

test('Listen opens Read, speaks the visible passage and pauses/resumes in place', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    await context.addInitScript(() => {
      const spoken: string[] = []
      Object.defineProperties(speechSynthesis, {
        speak: { value: (utterance: SpeechSynthesisUtterance) => {
          spoken.push(utterance.text)
          document.documentElement.dataset.spoken = spoken.join(' ')
          utterance.onstart?.(new Event('start') as SpeechSynthesisEvent)
        } },
        pause: { value: () => { document.documentElement.dataset.audio = 'paused' } },
        resume: { value: () => { document.documentElement.dataset.audio = 'resumed' } },
        cancel: { value: () => undefined }
      })
    })
    const page = await context.newPage()
    await enableSimple(page)
    await page.getByRole('button', { name: 'Notes', exact: true }).click()
    const nav = page.getByRole('navigation', { name: 'Main navigation' })
    await nav.getByRole('button', { name: 'Listen', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-spoken', /In the beginning/)
    await nav.getByRole('button', { name: 'Pause', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-audio', 'paused')
    await nav.getByRole('button', { name: 'Resume', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-audio', 'resumed')
    await expect(nav.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
    mock.assertMocked()
  } finally { await context.close() }
})

test('first setup offers Simple mode and saves it before opening Read', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper', true)
    const page = await context.newPage()
    await page.goto('/#/read')
    await page.getByLabel('Temporary password').fill('fixture temporary')
    await page.getByLabel('New password', { exact: true }).fill('fixture new password')
    await page.getByLabel('Confirm new password').fill('fixture new password')
    await page.getByRole('button', { name: 'Save new password' }).click()
    const simple = page.getByRole('switch', { name: 'Simple mode', exact: true })
    await target(simple)
    await simple.click()
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByRole('button', { name: 'Next' }).click()
    const saved = page.waitForResponse(response => response.url().includes('/api/me/preferences') && response.request().method() === 'PUT')
    await page.getByRole('button', { name: 'Finish and read' }).click()
    expect((await (await saved).json()).preferences.simpleMode).toBe(true)
    await page.getByRole('heading', { name: 'Genesis 1', exact: true }).waitFor()
    await checkNav(page)
    mock.assertMocked()
  } finally { await context.close() }
})
