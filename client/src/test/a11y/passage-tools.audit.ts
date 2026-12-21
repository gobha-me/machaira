import { expect, test, type Locator, type Page } from '@playwright/test'
import { variantJourneys, variantThemes, visitVariant, zoomViewport } from './fixtures/variantScreens'
import { auditFocus } from './manualChecks'

interface FocusTraceEvent {
  event: string
  target?: string
  related?: string | null
  active?: string | null
  held?: number
}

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

        const focusEvents: string[] = []
        if (journey.name === 'passage tools and connections') {
          page.on('console', message => {
            if (message.text().startsWith('tools focus ')) focusEvents.push(message.text())
          })
          await page.addInitScript(() => {
            const label = (el: EventTarget | null) => el instanceof Element
              ? el.getAttribute('aria-controls') ?? el.getAttribute('aria-label') ?? el.localName
              : null
            const breakpoint = window.matchMedia('(max-width: 768px)')
            const nativeMatchMedia = window.matchMedia.bind(window)
            let holdChange = false
            let closeBlurred = false
            let moveFocusOutside = false
            let releaseScheduled = false
            const held: (() => void)[] = []
            function releaseAfterBlur() {
              if (!closeBlurred || !held.length || releaseScheduled) return
              releaseScheduled = true
              requestAnimationFrame(() => {
                holdChange = false
                releaseScheduled = false
                console.log('tools focus ' + JSON.stringify({
                  event: 'deliver held media', active: label(document.activeElement), held: held.length
                }))
                for (const deliver of held.splice(0)) deliver()
                if (moveFocusOutside) {
                  document.querySelector<HTMLButtonElement>('button[aria-controls="study-partner"]')?.focus()
                }
              })
            }
            document.addEventListener('hold-tools-breakpoint', event => {
              holdChange = true
              closeBlurred = false
              moveFocusOutside = event instanceof CustomEvent && event.detail === 'outside'
            })
            window.matchMedia = query => {
              const media = nativeMatchMedia(query)
              if (query === breakpoint.media) media.addEventListener('change', event => {
                if (!holdChange) return
                event.stopImmediatePropagation()
                held.push(() => media.dispatchEvent(new MediaQueryListEvent('change', {
                  matches: event.matches, media: event.media
                })))
                releaseAfterBlur()
              }, { capture: true })
              return media
            }
            document.addEventListener('focusout', event => {
              if (!holdChange || label(event.target) !== 'Close passage tools' || event.relatedTarget) return
              // Release only once the native CSS blur and notification have both happened.
              closeBlurred = true
              releaseAfterBlur()
            })
            breakpoint.addEventListener('change', event => {
              console.log('tools focus ' + JSON.stringify({
                event: 'media', mobile: event.matches, active: label(document.activeElement)
              }))
            })
            for (const type of ['focusin', 'focusout']) document.addEventListener(type, event => {
              const focus = event as FocusEvent
              console.log('tools focus ' + JSON.stringify({
                event: type, target: label(focus.target), related: label(focus.relatedTarget),
                active: label(document.activeElement)
              }))
            }, { capture: true })
          })
        }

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

            // A closed Study partner must leave a visible reader control focused across the breakpoint.
            const verse = page.getByRole('button', { name: 'Select verse 1', exact: true })
            await verse.focus()
            await expect(verse).toBeFocused()
            await page.setViewportSize(desktopViewport)
            await expect(desktopRail).toHaveCount(1)
            await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
            await expect.soft(verse, 'focus while Study partner is already closed').toBeFocused()
            await page.setViewportSize(zoomViewport)
            await expect(mobileDrawer).toHaveCount(1)
            await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
            await expect.soft(verse, 'focus on returning to compact width').toBeFocused()

            await trigger.press('Enter')
            await expect(close).toBeFocused()
            const start = focusEvents.length
            await page.setViewportSize(desktopViewport)
            await expect(desktopRail).toBeVisible()
            await expect(close).toBeHidden()
            const passagePicker = page.locator('button[aria-controls="reader-book-picker"]')
            await expect(passagePicker).toBeVisible()
            await expect.soft(passagePicker).toBeFocused()
            expect.soft(await passagePicker.evaluate(el => el.matches(':focus-visible'))).toBe(true)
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
            await info.attach('Close resize event order', {
              body: focusEvents.slice(start).join('\n'), contentType: 'text/plain'
            })
            await page.setViewportSize(zoomViewport)
            await expect(mobileDrawer).toBeVisible()
            await expect(close).toBeVisible()
            await expect(close).not.toBeFocused()

            // Deliver the breakpoint to the app only after CSS has made Close lose focus.
            // A deliberate focus move after delivery must also survive the resize.
            for (const detail of ['restore', 'outside']) {
              await close.press('Escape')
              await expect(trigger).toBeFocused()
              await page.keyboard.press('Enter')
              await expect(close).toBeFocused()
              await page.evaluate(choice => document.dispatchEvent(new CustomEvent('hold-tools-breakpoint', {
                detail: choice
              })), detail)
              const earlyLossStart = focusEvents.length
              await page.setViewportSize(desktopViewport)
              await expect(desktopRail).toBeVisible()
              await expect(close).toBeHidden()
              await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
              const destination = detail === 'outside'
                ? page.getByRole('button', { name: 'Study partner', exact: true })
                : passagePicker
              await expect.soft(destination, 'focus after Close blurs early: ' + detail).toBeFocused()
              expect.soft(await destination.evaluate(el => el.matches(':focus-visible'))).toBe(true)
              const earlyLoss = focusEvents.slice(earlyLossStart).map(event =>
                JSON.parse(event.slice('tools focus '.length)) as FocusTraceEvent)
              await info.attach('Close early blur event order / ' + detail, {
                body: JSON.stringify(earlyLoss), contentType: 'application/json'
              })
              const blur = earlyLoss.findIndex(entry => entry.event === 'focusout' &&
                entry.target === 'Close passage tools' && entry.related === null && entry.active === 'body')
              const delivery = earlyLoss.findIndex(entry => entry.event === 'deliver held media' &&
                entry.active === 'body' && (entry.held ?? 0) > 0)
              expect(blur).toBeGreaterThanOrEqual(0)
              expect(delivery).toBeGreaterThan(blur)
              await page.setViewportSize(zoomViewport)
              await expect(mobileDrawer).toBeVisible()
              await expect(close).toBeVisible()
            }

            // Start the resize with focus deliberately outside the open drawer.
            await verse.focus()
            await expect(verse).toBeFocused()
            await page.setViewportSize(desktopViewport)
            await expect(desktopRail).toBeVisible()
            await expect.soft(verse).toBeFocused()
            await page.setViewportSize(zoomViewport)
            await expect(mobileDrawer).toBeVisible()
            await expect.soft(verse).toBeFocused()
          } else if (state === 'connections') {
            const note = drawer.getByRole('button', { name: 'Note', exact: true })
            await page.keyboard.press('Tab')
            await expect(note).toBeFocused()
            const originalNote = await note.evaluateHandle(el => el)
            await page.setViewportSize(desktopViewport)
            await expect(desktopRail).toBeVisible()
            await expect(drawer).toHaveCSS('position', 'sticky')
            await expect(backdrop).toBeHidden()
            await expect(note).toBeFocused()
            expect.soft(await note.evaluate((el, original) =>
              el === original && el === document.activeElement && el.matches(':focus-visible'), originalNote),
              'Note has keyboard focus after moving to the desktop rail').toBe(true)
            await page.setViewportSize(zoomViewport)
            await expect(mobileDrawer).toBeVisible()
            await expect(backdrop).toBeVisible()
            await expect(note).toBeFocused()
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

for (const motion of ['reduce', 'no-preference'] as const) {
  test.describe('reader focus after returning from desktop / ' + motion, () => {
    test.use({ reducedMotion: motion })
    for (const theme of variantThemes) {
      test(theme + ' / keep the newly focused verse clear of Tools', async ({ page }) => {
        const trigger = page.getByRole('button', { name: 'Tools', exact: true })
        const verse = page.getByRole('button', { name: 'Select verse 1', exact: true })
        const mobile = page.locator('.read > #passage-tools')
        const backdrop = page.locator('.tools-backdrop')
        async function tabTo(target: Locator) {
          for (let n = 0; n < 60; n++) {
            await page.keyboard.press('Tab')
            if (await target.evaluate(el => el === document.activeElement)) return
          }
          throw new Error('Keyboard did not reach ' + target.toString())
        }
        await visitVariant(page, theme, {
          name: 'verse return', route: 'read/WEB/Gen/1',
          async visit(p, capture) {
            await expect(p.locator('.verse')).toHaveCount(3)
            await capture('reader before Tools', trigger)
          }
        }, async () => {
          await tabTo(trigger)
          await page.keyboard.press('Enter')
          await expect(mobile.getByRole('button', { name: 'Close passage tools', exact: true })).toBeFocused()
          await expect(backdrop).toBeVisible()
          await page.setViewportSize(desktopViewport)
          await expect(page.locator('.read > .body .cols > #passage-tools')).toBeVisible()
          await expect(page.locator('button[aria-controls="reader-book-picker"]')).toBeFocused()
          await tabTo(verse)
          const original = await verse.evaluateHandle(el => el)
          try {
            await page.setViewportSize(zoomViewport)
            await expect(mobile).toHaveCount(1)
            await page.evaluate(() => new Promise<void>(resolve =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
            // Check before any more input can reveal the verse or change focus.
            const state = await verse.evaluate((el, prior) => {
              const box = el.getBoundingClientRect()
              const style = getComputedStyle(el)
              return {
                sameFocus: el === prior && el === document.activeElement && el.matches(':focus-visible'),
                ring: [style.outlineStyle, style.outlineWidth],
                inView: box.width > 0 && box.height > 0 && box.top >= 0 && box.left >= 0 &&
                  box.bottom <= innerHeight && box.right <= innerWidth
              }
            }, original)
            expect({
              ...state,
              uncovered: await ownsCenter(verse),
              drawer: await mobile.isVisible(),
              backdrops: await backdrop.count(),
              expanded: await trigger.getAttribute('aria-expanded')
            }).toEqual({
              sameFocus: true, ring: ['solid', '2px'], inView: true, uncovered: true,
              drawer: false, backdrops: 0, expanded: 'false'
            })
          } finally {
            await original.dispose()
          }
        })
      })
    }
  })
}
