import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { audit } from './audit'
import { auditFocus, auditReflow, auditSpacing } from './manualChecks'
import { auditBodyText } from './bodyTextChecks'
import { variantJourneys, variantThemes, visitVariant, zoomViewport } from './fixtures/variantScreens'

test.use({ viewport: zoomViewport, deviceScaleFactor: 2, reducedMotion: 'reduce', serviceWorkers: 'block' })

test('fixed-width and clipped content fail the reflow check', async ({ page }, info) => {
  await page.setContent(readFileSync(new URL('./fixtures/zoom-negative.html', import.meta.url), 'utf8'))
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([640, 360, 2])
  const findings = await auditReflow(page)
  const geometry = await page.locator('#start-control, #map-control, #map-contained').evaluateAll(elements =>
    elements.map(el => {
      const parent = el.parentElement!
      const clip = parent.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return {
        selector: '#' + el.id,
        box: [box.left - clip.left, box.top - clip.top, box.right - clip.left, box.bottom - clip.top],
        client: [parent.clientWidth, parent.clientHeight],
        scroll: [parent.scrollWidth, parent.scrollHeight]
      }
    }))
  await info.attach('fixture geometry and findings', {
    body: JSON.stringify({ geometry, findings }), contentType: 'application/json'
  })
  expect(geometry).toEqual([
    { selector: '#map-contained', box: [10, 10, 90, 42], client: [240, 100], scroll: [300, 180] },
    { selector: '#start-control', box: [-40, -12, 40, 20], client: [240, 100], scroll: [240, 100] },
    { selector: '#map-control', box: [10, 10, 310, 42], client: [240, 100], scroll: [310, 180] }
  ])
  expect.soft(findings.find(f => f.node === '#start-control')).toEqual({
    rule: 'content-clipped', node: '#start-control',
    value: 'box (-40, -12)–(40, 20) in 240×100px #start-clip (hidden / hidden)'
  })
  expect.soft(findings.find(f => f.node === '#map-control')).toEqual({
    rule: 'content-clipped', node: '#map-control',
    value: 'box (10, 10)–(310, 42) in 240×100px #map-overflow (hidden / hidden)'
  })
  expect.soft(findings.map(({ rule, node }) => [node, rule]).sort()).toEqual([
    ['#clipped', 'content-clipped'],
    ['#cropped', 'content-clipped'],
    ['#map-control', 'content-clipped'],
    ['#start-control', 'content-clipped'],
    ['#two-axis', 'two-axis-scroll'],
    ['html', 'two-axis-scroll']
  ])
  await page.locator('#start-control').evaluate(el => {
    Object.assign((el as HTMLElement).style, { left: '20px', top: '20px' })
  })
  await page.locator('#map-control').evaluate(el => { (el as HTMLElement).style.width = '80px' })
  const scrolled = await page.locator('#vertical').evaluate(el => {
    el.scrollTop = 50
    return { top: el.firstElementChild!.getBoundingClientRect().top - el.getBoundingClientRect().top, offset: el.scrollTop }
  })
  expect(scrolled.offset).toBe(50)
  expect(scrolled.top).toBeLessThan(-1)
  await page.locator('#two-axis, #clipped, #cropped').evaluateAll(elements => elements.forEach(el => el.remove()))
  const wide = page.locator('#wide')
  await wide.evaluate(el => { (el as HTMLElement).style.width = '100%' })
  expect(await auditReflow(page)).toEqual([])

  // Restore the original root-only overflow case, without the extra fixture rows.
  await page.locator('#start-clip, #map-overflow').evaluateAll(elements => elements.forEach(el => el.remove()))
  await wide.evaluate(el => { (el as HTMLElement).style.removeProperty('width') })
  expect(await auditReflow(page)).toEqual([
    { node: 'html', rule: 'horizontal-scroll', value: '720px content in 640px viewport' }
  ])
  await page.setViewportSize({ width: 1280, height: 720 })
  expect(await auditReflow(page)).toEqual([])

  await page.setViewportSize(zoomViewport)
  await wide.evaluate(el => { (el as HTMLElement).style.width = '641px' })
  expect(await auditReflow(page)).toEqual([])
  await wide.evaluate(el => { (el as HTMLElement).style.width = '642px' })
  expect(await auditReflow(page)).toEqual([
    { node: 'html', rule: 'horizontal-scroll', value: '642px content in 640px viewport' }
  ])
})

test('auto scrollports report only unreachable edges', async ({ page }, info) => {
  await page.setContent(readFileSync(new URL('./fixtures/zoom-negative.html', import.meta.url), 'utf8'))
  const port = page.locator('#start-clip')
  for (const [left, top] of [[-40, 10], [20, -12], [-40, -12], [20, 10]] as const) {
    const measured = await port.evaluate((el, [x, y]) => {
      const control = el.querySelector<HTMLButtonElement>('#start-control')!
      el.style.overflow = 'auto'
      Object.assign(control.style, { left: x + 'px', top: y + 'px' })
      el.scrollTo(-1000, -1000)
      const min = [el.scrollLeft, el.scrollTop]
      el.scrollTo(1000, 1000)
      const max = [el.scrollLeft, el.scrollTop]
      const box = control.getBoundingClientRect()
      const clip = el.getBoundingClientRect()
      return { min, max, left: box.left - clip.left, top: box.top - clip.top }
    }, [left, top] as const)
    const hits = (await auditReflow(page)).filter(f => f.node === '#start-control')
    await info.attach('auto at ' + left + ', ' + top, {
      body: JSON.stringify({ measured, hits }), contentType: 'application/json'
    })
    expect(measured).toEqual({ min: [0, 0], max: [0, 0], left, top })
    expect.soft(hits, 'start-edge findings at ' + left + ', ' + top).toEqual(left < 0 || top < 0 ? [{
      rule: 'content-clipped', node: '#start-control',
      value: 'box (' + left + ', ' + top + ')–(' + (left + 80) + ', ' + (top + 32) + ') in 240×100px #start-clip (auto / auto)'
    }] : [])
  }

  const scrolled = await port.evaluate(el => {
    const extent = document.createElement('div')
    Object.assign(extent.style, { width: '320px', height: '180px' })
    el.append(extent)
    el.scrollTo(1000, 1000)
    const box = el.querySelector('#start-control')!.getBoundingClientRect()
    const clip = el.getBoundingClientRect()
    return { offset: [el.scrollLeft, el.scrollTop], left: box.left - clip.left, top: box.top - clip.top }
  })
  const hits = (await auditReflow(page)).filter(f => f.node === '#start-clip' || f.node === '#start-control')
  await info.attach('reachable control in a scrolled two-axis port', {
    body: JSON.stringify({ scrolled, hits }), contentType: 'application/json'
  })
  expect(scrolled).toEqual({ offset: [80, 80], left: -60, top: -70 })
  expect(hits.map(({ node, rule }) => [node, rule])).toEqual([['#start-clip', 'two-axis-scroll']])
})

test('document viewport reports only unreachable edges', async ({ page }, info) => {
  await page.setContent(`<!doctype html><style>
    body { margin: 0; }
    button { position: absolute; width: 80px; height: 32px; }
    </style><button id="root-control">Read</button>`)
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([640, 360, 2])
  for (const [left, top] of [[-40, 10], [20, -12], [-40, -12], [20, 10], [20, 540]] as const) {
    const measured = await page.locator('#root-control').evaluate((control, [x, y]) => {
      Object.assign((control as HTMLButtonElement).style, { left: x + 'px', top: y + 'px' })
      const root = document.scrollingElement!
      root.scrollLeft = -1000
      root.scrollTop = -1000
      const min = [root.scrollLeft, root.scrollTop]
      const start = control.getBoundingClientRect()
      root.scrollLeft = 1000
      root.scrollTop = 1000
      const max = [root.scrollLeft, root.scrollTop]
      const end = control.getBoundingClientRect()
      return { min, max, start: [start.left, start.top], end: [end.right, end.bottom] }
    }, [left, top] as const)
    const findings = await auditReflow(page)
    await info.attach('document control at ' + left + ', ' + top, {
      body: JSON.stringify({ measured, findings }), contentType: 'application/json'
    })
    const travel = top === 540 ? 212 : 0
    expect(measured).toEqual({
      min: [0, 0], max: [0, travel], start: [left, top], end: [left + 80, top + 32 - travel]
    })
    expect.soft(findings.map(({ rule, node }) => ({ rule, node })), 'document edges at ' + left + ', ' + top)
      .toEqual(left < 0 || top < 0 ? [{ rule: 'content-clipped', node: '#root-control' }] : [])
    if (travel) {
      await page.evaluate(() => { document.scrollingElement!.scrollTop = 0 })
      expect(await auditReflow(page)).toEqual([])
    }
  }
})

for (const wrapped of [false, true]) {
  const name = wrapped ? 'wrapped relative document control' : 'relative document control'
  test(name + ' reports an unreachable start edge', async ({ page }, info) => {
    const button = '<button id="relative-control">Save</button>'
    await page.setContent(`<!doctype html><style>
      body { margin: 0; }
      button { display: block; position: relative; width: 110px; height: 32px; }
      </style>${wrapped ? '<div id="app">' + button + '</div>' : button}`)
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([640, 360, 2])

    const control = page.locator('#relative-control')
    for (const offset of [0, 20, -40]) {
      const measured = await control.evaluate((element, offset) => {
        element.style.left = offset + 'px'
        const ancestors = []
        for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
          ancestor.scrollLeft = -1000
          ancestor.scrollTop = -1000
          const min = [ancestor.scrollLeft, ancestor.scrollTop]
          ancestor.scrollLeft = 1000
          ancestor.scrollTop = 1000
          ancestors.push({ name: ancestor.id || ancestor.tagName, min, max: [ancestor.scrollLeft, ancestor.scrollTop] })
        }
        const { left, top, right, bottom } = element.getBoundingClientRect()
        return { box: [left, top, right, bottom], ancestors }
      }, offset)
      const findings = await auditReflow(page)
      await info.attach(name + ' at ' + offset, {
        body: JSON.stringify({ measured, findings }), contentType: 'application/json'
      })
      expect(measured).toEqual({
        box: [offset, 0, offset + 110, 32],
        ancestors: (wrapped ? ['app', 'BODY', 'HTML'] : ['BODY', 'HTML'])
          .map(name => ({ name, min: [0, 0], max: [0, 0] }))
      })
      expect.soft(findings, name + ' at ' + offset).toEqual(offset < 0 ? [{
        rule: 'content-clipped', node: '#relative-control',
        value: 'box (-40, 0)–(70, 32) outside reachable area of 640×360px document viewport'
      }] : [])
    }

    const scrolled = await control.evaluate(element => {
      element.style.left = '20px'
      element.style.top = '540px'
      const root = document.scrollingElement!
      const start = element.getBoundingClientRect().top
      root.scrollTop = 1000
      return { start, bottom: element.getBoundingClientRect().bottom, travel: root.scrollTop }
    })
    const findings = await auditReflow(page)
    await info.attach(name + ' at the end of document scroll', {
      body: JSON.stringify({ scrolled, findings }), contentType: 'application/json'
    })
    expect(scrolled).toEqual({ start: 540, bottom: 360, travel: 212 })
    expect(findings).toEqual([])
    await page.evaluate(() => { document.scrollingElement!.scrollTop = 0 })
    expect(await auditReflow(page)).toEqual([])
  })
}

test('indented text reports an unreachable scrollport start edge', async ({ page }, info) => {
  await page.setContent(`<!doctype html><style>
    body { margin: 0; }
    section { width: 240px; height: 40px; overflow: auto; }
    p { margin: 0; font: 16px/20px monospace; }
    </style><section id="text-port"><p id="indented">Unreachable text</p></section>`)
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([640, 360, 2])

  for (const offset of [0, 20, -40]) {
    const measured = await page.locator('#indented').evaluate((text, offset) => {
      text.style.textIndent = offset + 'px'
      const port = text.parentElement!
      port.scrollLeft = -1000
      const min = port.scrollLeft
      const range = document.createRange()
      range.selectNodeContents(text)
      const left = range.getBoundingClientRect().left - port.getBoundingClientRect().left
      port.scrollLeft = 1000
      return { left, min, max: port.scrollLeft, width: port.clientWidth }
    }, offset)
    const findings = await auditReflow(page)
    await info.attach('text indent at ' + offset, {
      body: JSON.stringify({ measured, findings }), contentType: 'application/json'
    })
    expect(measured).toEqual({ left: offset, min: 0, max: 0, width: 240 })
    expect.soft(findings.map(({ rule, node }) => ({ rule, node })), 'text indent at ' + offset)
      .toEqual(offset < 0 ? [{ rule: 'content-clipped', node: '#indented' }] : [])
    if (offset < 0) expect.soft(findings[0]?.value ?? '').toMatch(/^text \(-40, .* in 240×40px #text-port \(auto \/ auto\)$/)
  }

  const scrolled = await page.locator('#indented').evaluate(text => {
    const port = text.parentElement!
    text.style.textIndent = '20px'
    text.textContent = 'Normally wrapped text '.repeat(12).trim()
    const range = document.createRange()
    range.selectNodeContents(text)
    port.scrollTop = 1000
    return { top: range.getBoundingClientRect().top - port.getBoundingClientRect().top,
      lines: range.getClientRects().length, offset: port.scrollTop, horizontal: port.scrollLeft }
  })
  const findings = await auditReflow(page)
  await info.attach('reachable wrapped text in a scrolled port', {
    body: JSON.stringify({ scrolled, findings }), contentType: 'application/json'
  })
  expect(scrolled.lines).toBeGreaterThan(1)
  expect(scrolled.top).toBeLessThan(-1)
  expect(scrolled.offset).toBeGreaterThan(0)
  expect(scrolled.horizontal).toBe(0)
  expect(findings).toEqual([])
})

for (const theme of variantThemes) for (const journey of variantJourneys) {
  test(`200% zoom / ${theme} / ${journey.name}`, async ({ page }, info) => {
    await visitVariant(page, theme, journey, async state => {
      const scope = { screen: state, theme, viewport: zoomViewport.width }
      const axe = await audit(page, scope, [])
      const findings = {
        axe: axe.findings.filter(finding => finding.disposition === 'new'),
        reflow: await auditReflow(page),
        bodyText: await auditBodyText(page),
        spacing: await auditSpacing(page),
        focus: await auditFocus(page)
      }
      await info.attach(state, { body: JSON.stringify({ scope, ...findings }), contentType: 'application/json' })
      for (const [check, failures] of Object.entries(findings)) {
        expect.soft(failures, `${state} / ${check}`).toEqual([])
      }
    })
  })
}
