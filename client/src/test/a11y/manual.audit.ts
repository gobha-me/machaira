import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { auditBodyText, auditFocus, auditSpacing, manualFailures } from './manualChecks'

test('committed negative fixture detects obscured focus, missing focus and broken spacing', async ({ page }) => {
  await page.setContent(readFileSync(new URL('./fixtures/manual-negative.html', import.meta.url), 'utf8'))
  const focus = await auditFocus(page)
  expect(focus).toEqual(expect.arrayContaining([
    expect.objectContaining({ rule: 'focus-obscured', node: '#covered' }),
    expect.objectContaining({ rule: 'focus-indicator', node: '#no-indicator' })
  ]))
  expect(focus.filter(f => f.node === '#ordinary')).toEqual([])
  const spacing = await auditSpacing(page)
  expect(spacing).toEqual(expect.arrayContaining([
    expect.objectContaining({ rule: 'text-clipped', node: '#clipped' }),
    expect.objectContaining({ rule: 'text-overlap', node: '#overlap-one + #overlap-two' })
  ]))
  expect(manualFailures(['fixture'], [{ scope: 'fixture', findings: [...focus, ...spacing] }], []).newFailures).toHaveLength(4)
  expect(await page.locator('#clipped').evaluate(el => getComputedStyle(el).letterSpacing)).toBe('normal')
})

test('ordinary text and visible partially clipped focus pass, and all tab stops are visited', async ({ page }) => {
  await page.setContent(`<main><button id="first">First</button>
    <div style="width: 130px; overflow-x: auto"><button id="partial" style="width: 300px">Partial</button></div>
    <button id="last">Last</button><p>Text wraps naturally.</p><p>More text.</p></main>`)
  await page.evaluate(() => {
    document.addEventListener('focusin', event => {
      document.body.dataset.visited = (document.body.dataset.visited ?? '') + (event.target as HTMLElement).id + ','
    })
  })
  expect(await auditFocus(page)).toEqual([])
  expect((await page.locator('body').getAttribute('data-visited'))?.split(',')).toEqual(expect.arrayContaining(['first', 'partial', 'last']))
  expect(await auditSpacing(page)).toEqual([])
})

test('manual baseline is exact, shrink-only and checks scope completeness', () => {
  const scope = 'paper/320/settings'
  const entry = { scopes: [scope], rule: 'focus-indicator', node: '#first', reason: 'Existing missing outline', issue: 'https://github.com/gobha-me/machaira/issues/1' }
  const known = { rule: entry.rule, node: entry.node }
  expect(manualFailures([scope], [{ scope, findings: [known] }], [entry])).toEqual({ missing: [], stale: [], newFailures: [] })
  expect(manualFailures([scope], [{ scope, findings: [known, { ...known, node: '#other' }] }], [entry]).newFailures).toEqual([{ scope, ...known, node: '#other' }])
  expect(manualFailures([scope], [{ scope, findings: [] }], [entry]).stale).toEqual([{ rule: entry.rule, node: entry.node, reason: entry.reason, issue: entry.issue, scope }])
  expect(manualFailures([scope], [], [entry]).missing).toEqual([scope])
  expect(manualFailures([scope], [{ scope, findings: [known, known] }], [entry]).newFailures).toHaveLength(2)
  expect(() => manualFailures([scope], [], [{ ...entry, scopes: [scope, scope] }])).toThrow(/duplicate/)
  expect(() => manualFailures([scope], [], [{ ...entry, issue: 'no-link' }])).toThrow(/Invalid/)
  const second = 'ink/320/settings'
  expect(manualFailures([scope, second], [{ scope, findings: [known] }, { scope: second, findings: [] }],
    [{ ...entry, scopes: [scope, second] }]).stale).toEqual([expect.objectContaining({ scope: second })])
})

test('spacing distinguishes scrolling and deliberate overlay layers from lost text', async ({ page }) => {
  await page.setContent(`<main style="height: 100px; overflow: hidden; position: relative">
    <article style="height: 100px; overflow-y: auto">
      <p>Visible paragraph</p><p>Reachable with scrolling</p><p>Also reachable with scrolling</p>
      <p id="lost" style="height: 8px; overflow: hidden">Actually lost text</p>
    </article>
    <aside role="dialog" style="position: absolute; top: 0; left: 0; z-index: 3; background: white"><p>Overlay text</p></aside>
  </main>`)
  expect(await auditSpacing(page)).toEqual([{ rule: 'text-clipped', node: '#lost' }])
})

test('overlap ignores offscreen scroll content behind adjacent navigation but catches overlapping text within the scroller', async ({ page }) => {
  await page.setContent(`<main>
    <article style="height: 50px; overflow-y:auto; position:relative">
      <p style="margin:0">First paragraph</p>
      <p style="position:absolute;top:90px;left:0;margin:0" id="one">Offscreen overlapping</p>
      <p style="position:absolute;top:90px;left:0;margin:0" id="two">Offscreen text</p>
    </article>
    <nav style="height:100px;padding-top:40px">Adjacent navigation</nav>
  </main>`)
  expect(await auditSpacing(page)).toEqual([{ rule: 'text-overlap', node: '#one + #two' }])
})

test('a one-stop focus trap still needs a focus-specific indicator', async ({ page }) => {
  await page.setContent('<button id="only" style="outline:2px solid blue">Only stop</button>')
  await page.locator('#only').focus()
  await page.evaluate(() => document.addEventListener('keydown', event => {
    if (event.key === 'Tab') event.preventDefault()
  }))
  expect(await auditFocus(page)).toEqual([{ rule: 'focus-indicator', node: '#only' }])
  await page.addStyleTag({ content: '#only:focus { outline:4px solid blue !important; }' })
  expect(await auditFocus(page)).toEqual([])
})

test('non-scrollable clipping cannot hide a focus centre', async ({ page }) => {
  await page.setContent('<main><div style="width:30px;overflow:clip"><button id="clipped-stop" style="width:200px">Clipped</button></div></main>')
  expect(await auditFocus(page)).toEqual([{ rule: 'focus-obscured', node: '#clipped-stop' }])
})

test('body text uses computed styles and cannot be baselined', async ({ page }) => {
  await page.setContent(readFileSync(new URL('./fixtures/body-text-negative.html', import.meta.url), 'utf8'))
  const findings = await auditBodyText(page)
  expect(findings).toEqual([
    { rule: 'body-font-size', node: '#small' },
    { rule: 'body-line-height', node: '#tight' },
    { rule: 'body-line-height', node: '#normal' },
    { rule: 'body-text-align', node: '#inherited' },
    { rule: 'body-text-transform', node: '#inherited' }
  ])
  const observations = [{ scope: 'fixture', findings }]
  expect(manualFailures(['fixture'], observations, []).newFailures).toHaveLength(5)
  for (const finding of findings) {
    expect(() => manualFailures(['fixture'], observations, [{
      ...finding, scopes: ['fixture'], reason: 'Short text', issue: 'https://github.com/gobha-me/machaira/issues/432'
    }])).toThrow(/Invalid/)
  }
  await page.setContent('<body id="body" style="font: 15px/1.5 serif">Body text</body>')
  expect(await auditBodyText(page)).toEqual([{ rule: 'body-font-size', node: '#body' }])
})

test('reader prose is checked even when rendered without paragraph tags', async ({ page }) => {
  await page.setContent(`<body style="font: 16px/1.5 serif">
    <span id="verse" class="verse" style="font-size: 15.9px">Verse</span>
    <div id="compare" class="cp-verse" style="line-height: 1.49">Comparison</div>
    <article><div id="entry" class="text serif" style="text-align: justify">Book text</div></article>
    <p style="font-size: 20px">Larger paragraph with proportional leading.</p>
    <p class="sr-only" style="font-size: 12px">Screen reader announcement</p>
  </body>`)
  expect(await auditBodyText(page)).toEqual([
    { rule: 'body-font-size', node: '#verse' },
    { rule: 'body-line-height', node: '#compare' },
    { rule: 'body-text-align', node: '#entry' }
  ])
})
