import { expect, test, type Locator, type Page } from '@playwright/test'
import { variantJourneys, variantThemes, visitVariant, zoomViewport } from './fixtures/variantScreens'
import { auditFocus } from './manualChecks'

const desktopViewport = { width: 1024, height: 768 }
const drawerStates = ['passage tools drawer', 'connections', 'word study card', 'compare card', 'commentary card']
const drawerJourneys = variantJourneys.filter(journey =>
  journey.name === 'passage tools and connections' || drawerStates.includes(journey.name)
)

test.use({ viewport: zoomViewport, deviceScaleFactor: 2, serviceWorkers: 'block' })

function ownsCenter(control: Locator, coverId?: string) {
  return control.evaluate((element, id) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    const hit = document.elementFromPoint(x + width / 2, y + height / 2)
    return id ? hit?.id === id : !!hit && element.contains(hit)
  }, coverId)
}

async function checkCoveredClose(page: Page, close: Locator) {
  const cover = await close.evaluateHandle(element => {
    const { x, y, width, height } = element.getBoundingClientRect()
    const cover = document.createElement('div')
    cover.id = 'close-cover'
    Object.assign(cover.style, {
      position: 'fixed', zIndex: '2147483647', background: 'black', pointerEvents: 'auto',
      left: (x - 6) + 'px', top: (y - 6) + 'px', width: (width + 12) + 'px', height: (height + 12) + 'px'
    })
    document.body.append(cover)
    return cover
  })
  try {
    expect(await ownsCenter(close, 'close-cover')).toBe(true)
    expect(await ownsCenter(close)).toBe(false)
    expect(await auditFocus(page)).toContainEqual({
      node: '#passage-tools > div:nth-of-type(1) > button', rule: 'focus-obscured'
    })
  } finally {
    await cover.evaluate(element => element.remove())
    await cover.dispose()
  }
  expect(await ownsCenter(close)).toBe(true)
}

for (const reducedMotion of ['reduce', 'no-preference'] as const) {
  test.describe('passage tools at 200% zoom / ' + reducedMotion, () => {
    test.use({ reducedMotion })
    for (const theme of variantThemes) for (const journey of drawerJourneys) {
      test(theme + ' / ' + journey.name, async ({ page }, info) => {
        const drawer = page.locator('#passage-tools')
        const mobileDrawer = page.locator('.read > #passage-tools')
        const desktopRail = page.locator('.read > .body .cols > #passage-tools')
        const backdrop = page.locator('.tools-backdrop')
        const close = drawer.getByRole('button', { name: 'Close passage tools', exact: true })
        const trigger = page.getByRole('button', { name: 'Tools', exact: true })

        await visitVariant(page, theme, journey, async state => {
          if (!drawerStates.includes(state)) return

          // Tab through the live drawer so the native keyboard focus indicator is engaged.
          await close.press('Tab')
          if (state === 'connections') {
            await expect(drawer.getByRole('button', { name: 'Note', exact: true })).toBeFocused()
          }
          await page.keyboard.press('Shift+Tab')
          await expect(close).toBeFocused()
          await expect(close).toHaveCSS('outline-style', 'solid')
          await expect(close).toHaveCSS('outline-width', '2px')
          expect(await ownsCenter(close)).toBe(true)

          const layout = await close.evaluate(element => {
            const scroller = document.querySelector('.read > .body')!
            const drawer = document.getElementById('passage-tools')!
            const backdrop = document.querySelector('.tools-backdrop')!
            const box = (el: Element) => el.getBoundingClientRect().toJSON()
            return {
              siblings: [drawer, backdrop].every(el => el.parentElement === scroller.parentElement),
              viewport: [innerWidth, innerHeight, devicePixelRatio],
              scrollerTop: scroller.getBoundingClientRect().top,
              drawer: box(drawer), backdrop: box(backdrop), close: box(element),
              drawerPosition: getComputedStyle(drawer).position,
              drawerBackground: getComputedStyle(drawer).backgroundColor,
              drawerShadow: getComputedStyle(drawer).boxShadow,
              backdropBackground: getComputedStyle(backdrop).backgroundColor,
              outline: getComputedStyle(element).outline,
              outlineOffset: getComputedStyle(element).outlineOffset,
              focusVisible: element.matches(':focus-visible')
            }
          })
          await info.attach(state + ' layout', { body: JSON.stringify(layout), contentType: 'application/json' })
          expect.soft(layout.siblings, state + ': mobile overlay beside the scroller').toBe(true)
          expect(layout.viewport).toEqual([640, 360, 2])
          expect(layout.drawerPosition).toBe('fixed')
          expect(layout.drawer).toMatchObject({ left: 8, right: 632, bottom: 302 })
          expect(layout.backdrop).toMatchObject({ left: 0, right: 640, top: 0, bottom: 302 })
          expect(layout.close).toMatchObject({ width: 44, height: 44 })
          expect(layout.focusVisible).toBe(true)
          expect.soft(await auditFocus(page), state + ' unobscured keyboard focus').toEqual([])

          if (state === 'passage tools drawer') {
            await checkCoveredClose(page, close)

            await page.keyboard.press('Escape')
            await expect(drawer).toBeHidden()
            await expect(backdrop).toHaveCount(0)
            await expect(trigger).toBeFocused()
            await page.keyboard.press('Enter')
            await expect(close).toBeFocused()
            // The upper edge of the backdrop remains exposed even with a full drawer.
            expect(await backdrop.evaluate(el => document.elementFromPoint(16, 12) === el)).toBe(true)
            await page.mouse.click(16, 12)
            await expect(drawer).toBeHidden()
            await expect(backdrop).toHaveCount(0)
            await expect(trigger).toBeFocused()
            await page.keyboard.press('Enter')
            await expect(close).toBeFocused()

            await page.setViewportSize(desktopViewport)
            await expect(desktopRail).toBeVisible()
            await expect(close).toBeHidden()
            const passagePicker = page.locator('button[aria-controls="reader-book-picker"]')
            const active = await page.evaluate(() => {
              const element = document.activeElement
              return {
                tag: element?.localName,
                controls: element?.getAttribute('aria-controls'),
                label: element?.getAttribute('aria-label') || element?.textContent?.trim(),
                focusVisible: element?.matches(':focus-visible')
              }
            })
            await info.attach('focus after Close hides', { body: JSON.stringify(active), contentType: 'application/json' })
            await expect(passagePicker).toBeVisible()
            await expect.soft(passagePicker).toBeFocused()
            expect.soft(await passagePicker.evaluate(el => el.matches(':focus-visible'))).toBe(true)
            await page.setViewportSize(zoomViewport)
            await expect(mobileDrawer).toBeVisible()
            await expect(close).toBeVisible()
            await expect(close).not.toBeFocused()

            // Start the resize with focus deliberately outside the open drawer.
            const partner = page.getByRole('button', { name: 'Study partner', exact: true })
            await partner.focus()
            await page.setViewportSize(desktopViewport)
            await expect(desktopRail).toBeVisible()
            await expect(partner).toBeFocused()
            await page.setViewportSize(zoomViewport)
            await expect(mobileDrawer).toBeVisible()
            await expect(partner).toBeFocused()
          } else if (state === 'connections') {
            const note = drawer.getByRole('button', { name: 'Note', exact: true })
            await page.keyboard.press('Tab')
            await expect(note).toBeFocused()
            const originalNote = await note.evaluateHandle(el => el)
            await page.setViewportSize(desktopViewport)
            await expect(desktopRail).toBeVisible()
            await expect(drawer).toHaveCSS('position', 'sticky')
            await expect(backdrop).toBeHidden()
            expect.soft(await note.evaluate((el, original) =>
              el === original && el === document.activeElement && el.matches(':focus-visible'), originalNote),
              'Note has keyboard focus after moving to the desktop rail').toBe(true)
            await page.setViewportSize(zoomViewport)
            await expect(mobileDrawer).toBeVisible()
            await expect(backdrop).toBeVisible()
            expect.soft(await note.evaluate((el, original) =>
              el === original && el === document.activeElement && el.matches(':focus-visible'), originalNote),
              'Note has keyboard focus after moving back to the mobile drawer').toBe(true)
            await originalNote.dispose()
            await page.keyboard.press('Shift+Tab')
            await expect(close).toBeFocused()
            await page.keyboard.press('Shift+Tab')
            await expect(drawer.locator(':focus')).toHaveCount(1)
            await expect(close).not.toBeFocused()
            await page.keyboard.press('Tab')
            await expect(close).toBeFocused()
            await page.keyboard.press('Shift+Tab')
            await page.keyboard.press('Escape')
            await expect(drawer).toBeHidden()
            await expect(page.getByRole('button', { name: 'Select verse 1', exact: true })).toBeFocused()
          } else {
            await page.keyboard.press('Escape')
            await expect(drawer).toBeHidden()
            await expect(backdrop).toHaveCount(0)
            await expect(trigger).toBeFocused()
          }
        })
      })
    }
  })
}
