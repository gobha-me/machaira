import { expect, test, type Locator, type Page } from '@playwright/test'
import { variantJourneys, variantThemes, visitVariant, zoomViewport } from './fixtures/variantScreens'
import { auditFocus } from './manualChecks'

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
          } else if (state === 'connections') {
            const note = drawer.getByRole('button', { name: 'Note', exact: true })
            await page.keyboard.press('Tab')
            await expect(note).toBeFocused()
            await page.setViewportSize({ width: 1024, height: 768 })
            await expect(page.locator('.read > .body .cols > #passage-tools')).toBeVisible()
            await expect(drawer).toHaveCSS('position', 'sticky')
            await expect(backdrop).toBeHidden()
            await page.setViewportSize(zoomViewport)
            await expect(page.locator('.read > #passage-tools')).toBeVisible()
            await expect(backdrop).toBeVisible()
            await close.press('Tab')
            await expect(note).toBeFocused()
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
