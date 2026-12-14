import { test, expect, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { applyVars, type ThemeId } from '../../theme'
import { applyReaderFont } from '../../readerFonts'
import { renderReportOnly } from './reportOnly'
import { auditFocus, auditMotion, auditSpacing, desktopZoom, manualFailures, type ManualObservation, type ManualBaseline } from './manualChecks'
import { audit, baselineCoverage, matrixFailures, scopeKey, staleEntries, validateBaseline, type Observation, type BaselineEntry } from './audit'
import { themes, widths, mockApp } from './fixtures/app'
import { FAILING_TAGS, BEST_PRACTICE_TAG, FAILING_BEST_PRACTICE_RULES, AAA_TAG } from './rules'

const readerFonts = [undefined, 'atkinson', 'opendyslexic', 'lexend'] as const
const mapScreens = ['map diagram', 'map list', 'map similarity']
const screens = [
  'sign-in', 'temporary password', 'setup 1', 'setup 2', 'setup 3', 'reader chapter',
  'book picker', 'active chapter hover', 'translation picker', 'passage actions',
  'connections', 'note composer', 'study partner', 'settings', 'library',
  'library available details', 'library installed details', 'search exact',
  'search meaning', 'general book reader', 'journal', 'plan', 'study', ...mapScreens
]
const manualBaseline = JSON.parse(readFileSync(new URL('./manual-baseline.json', import.meta.url), 'utf8')) as ManualBaseline[]
const baseline = JSON.parse(readFileSync(new URL('./baseline.json', import.meta.url), 'utf8')) as BaselineEntry[]

async function assertSignInReady(page: Page, timeout = 5_000) {
  await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeVisible({ timeout })
  await expect(page.getByLabel('Username', { exact: true })).toBeVisible({ timeout })
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible({ timeout })
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled({ timeout })
}

// AuthScreen normally renders with the default signed-out appearance. Stress-test
// its actual DOM under the same production tokens as the member matrix without
// activating anybody's preferences or changing sign-in behavior.
async function applySignInAppearance(page: Page, theme: ThemeId, readerFont: typeof readerFonts[number]) {
  const fixtureWindow = new Window()
  const fixtureRoot = fixtureWindow.document.documentElement as unknown as HTMLElement
  applyVars(fixtureRoot, { theme, accent: '#8A3B34', textScale: 1 })
  applyReaderFont(fixtureRoot, readerFont ?? null)
  const css = fixtureRoot.style.cssText
  await fixtureWindow.happyDOM.close()
  const priorStyle = await page.evaluate(({ theme, readerFont, css }) => {
    const root = document.documentElement
    const prior = root.style.cssText
    root.style.cssText = css
    root.dataset.theme = theme
    if (readerFont) root.dataset.readerFont = readerFont
    return prior
  }, { theme, readerFont, css })
  return () => page.evaluate(prior => {
    const root = document.documentElement
    root.style.cssText = prior
    root.dataset.theme = 'paper'
    delete root.dataset.readerFont
  }, priorStyle)
}

test('required audit scopes include sign-in, Plan and Study; missing sign-in fails coverage', () => {
  expect(screens).toEqual(expect.arrayContaining(['sign-in', 'plan', 'study', ...mapScreens]))
  const observations: Observation[] = screens.map(screen => ({
    screen, theme: 'paper', viewport: 320, findings: []
  }))
  expect(baselineCoverage(observations.map(scopeKey),
    observations.filter(scope => scope.screen !== 'sign-in'), baseline).missing).toEqual(['paper/320/sign-in'])
})

test('blank sign-in fixture is rejected by the real matrix readiness gate', async ({ page }) => {
  await page.setContent('<!doctype html><html lang="en"><title>Sword</title><body><main></main></body></html>')
  await expect(assertSignInReady(page, 200)).rejects.toThrow('Welcome back')
})

test('WCAG 2.2 AA policy constants', () => {
  expect(FAILING_TAGS).toEqual(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
  expect(BEST_PRACTICE_TAG).toBe('best-practice')
  expect(FAILING_BEST_PRACTICE_RULES).toEqual(['landmark-one-main', 'region', 'page-has-heading-one', 'heading-order', 'landmark-unique', 'skip-link', 'landmark-no-duplicate-main', 'landmark-main-is-top-level'])
  expect(AAA_TAG).toBe('wcag2aaa')
})

test('baseline schema uses approved issue URLs and matching components', () => {
  validateBaseline(baseline)
})

test('negative fixture exposes new contrast violation; clean fixture exposes stale entry', async ({ page }, info) => {
  const html = readFileSync(new URL('./fixtures/negative.html', import.meta.url), 'utf8')
  const scope = { screen: 'negative fixture', theme: 'paper', viewport: 1280 }
  await page.setContent(html)
  const negative = await audit(page, scope, baseline)
  await info.attach('negative fixture', { body: JSON.stringify(negative), contentType: 'application/json' })
  expect(negative.findings, 'Known contrast break must be a new unbaselined failure').toEqual(
    expect.arrayContaining([expect.objectContaining({ rule: 'color-contrast', disposition: 'new', target: ['#contrast-break'] })]))
  await page.setContent('<!doctype html><html lang="en"><title>Clean fixture</title><body><main><h1>Clean fixture</h1></main></body></html>')
  const synthetic = [{ rule: 'color-contrast', node: '#contrast-break', reason: 'Synthetic stale test',
    issue: 'synthetic', scopes: [{ ...scope, maxNodes: 1 }] }]
  const clean = await audit(page, scope, synthetic)
  expect(clean.findings.filter(f => f.disposition === 'new')).toEqual([])
  expect(staleEntries(synthetic, [clean])).toEqual([{ issue: 'synthetic', scope: scopeKey(scope) }])
})

for (const fixture of [
  { rule: 'landmark-no-duplicate-main', body: '<main aria-label="Library"><h1>Library</h1></main><main aria-label="Details"><h2>Details</h2></main>' },
  { rule: 'landmark-main-is-top-level', body: '<section aria-label="Nested section"><main><h1>Library</h1></main></section>' }
]) {
  test(`negative landmark fixture enforces ${fixture.rule}`, async ({ page }) => {
    const scope = { screen: 'negative landmark fixture', theme: 'paper', viewport: 1280 }
    await page.setContent(`<!doctype html><html lang="en"><title>Library fixture</title><body>${fixture.body}</body></html>`)
    const result = await audit(page, scope, baseline)
    expect(result.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: fixture.rule, disposition: 'new' })
    ]))

    await page.setContent('<!doctype html><html lang="en"><title>Library fixture</title><body><main><h1>Library</h1></main></body></html>')
    const clean = await audit(page, scope, baseline)
    expect(clean.findings.filter(finding => finding.rule === fixture.rule)).toEqual([])
  })
}

test('incomplete scope coverage skips stale baseline checking', () => {
  const audited = { screen: 'clean fixture', theme: 'paper', viewport: 1280, findings: [] }
  const absent = { screen: 'missing fixture', theme: 'ink', viewport: 320, findings: [] }
  const expected = [audited, absent].map(scopeKey)
  const synthetic = [{ rule: 'color-contrast', node: '#contrast-break', reason: 'Synthetic stale test',
    issue: 'synthetic', scopes: [{ screen: absent.screen, theme: absent.theme, viewport: absent.viewport, maxNodes: 1 }] }]

  expect(baselineCoverage(expected, [audited], synthetic)).toEqual({
    missing: ['ink/320/missing fixture'], stale: null
  })
  expect(baselineCoverage(expected, [audited, absent], synthetic)).toEqual({
    missing: [], stale: [{ issue: 'synthetic', scope: scopeKey(absent) }]
  })
})

const settingsBaseline: BaselineEntry = {
  rule: 'button-name', node: 'button.toggle[role="switch"]',
  reason: 'Historical Settings switch name defect',
  issue: 'https://github.com/gobha-me/machaira/issues/316',
  scopes: [
    { screen: 'settings', theme: 'paper', viewport: 320, maxNodes: 1 },
    { screen: 'settings', theme: 'paper', viewport: 1280, maxNodes: 1 }
  ]
}

test('baseline counts must be positive integers and stay below reviewed scope ceilings', () => {
  validateBaseline([settingsBaseline])
  const first = settingsBaseline.scopes[0]!
  for (const scopes of [
    [], [first, first], [{ ...first, screen: 'journal' }],
    [{ ...first, theme: 'unknown' }], [{ ...first, viewport: 390 }],
    [{ ...first, readerFont: 'lexend' }],
    [{ ...first, maxNodes: 8 }], [{ ...first, maxNodes: 0 }], [{ ...first, maxNodes: 1.5 }]
  ]) {
    expect(() => validateBaseline([{ ...settingsBaseline, scopes }])).toThrow(/baseline/i)
  }
  // Arbitrary tuple subsets can be pruned without granting new combinations.
  validateBaseline([{ ...settingsBaseline, scopes: [first, { ...first, theme: 'ink', viewport: 1280 }] }])
  const drawer: BaselineEntry = {
    rule: 'color-contrast',
    node: '.drawer :is(#library-details-title, p:not([class]), dd, .coverage > span)',
    reason: 'Historical drawer contrast defect',
    issue: 'https://github.com/gobha-me/machaira/issues/320',
    scopes: [
      { screen: 'library available details', theme: 'ink', viewport: 320, maxNodes: 9 },
      { screen: 'library installed details', theme: 'ink', viewport: 1280, maxNodes: 8 }
    ]
  }
  validateBaseline([drawer])
  expect(() => validateBaseline([{ ...drawer, scopes: [{ ...drawer.scopes[1]!, maxNodes: 9 }] }])).toThrow(/baseline/i)
})

test('Map axis baseline is pinned to the two real diagram states and 66-node ceiling', () => {
  const entry: BaselineEntry = {
    rule: 'target-size', node: 'button.axis-node',
    reason: 'Historical dense map axis', issue: 'https://github.com/gobha-me/machaira/issues/442',
    scopes: [{ screen: 'map diagram', theme: 'paper', viewport: 320, maxNodes: 66 }]
  }
  validateBaseline([entry])
  const scope = entry.scopes[0]!
  const zoom = { ...scope, screen: 'map similarity', viewport: 640 }
  validateBaseline([{ ...entry, scopes: [zoom] }])
  for (const invalid of [{ ...zoom, theme: 'ink' }, { ...zoom, screen: 'map diagram' }, { ...scope, maxNodes: 67 }, { ...scope, screen: 'map list' }, { ...scope, readerFont: 'lexend' }]) {
    expect(() => validateBaseline([{ ...entry, scopes: [invalid] }])).toThrow(/baseline/i)
  }
})

test('a broad selector cannot baseline a second matching node; partial stale scopes fail', async ({ page }) => {
  const scope = { screen: 'settings', theme: 'paper', viewport: 320 }
  const other = { ...scope, viewport: 1280 }
  const expected = [scopeKey(scope), scopeKey(other)].sort()
  await page.setContent(readFileSync(new URL('./fixtures/baseline-count.html', import.meta.url), 'utf8'))
  const overflow = await audit(page, scope, [settingsBaseline])
  expect(overflow.findings.filter(f => f.rule === 'button-name' && f.disposition === 'new'))
    .toEqual(expect.arrayContaining([
      expect.objectContaining({ target: ['#extra-switch'], baselineOverflow: { maximum: 1, observed: 2 } })
    ]))
  // A single matching node within the pinned count is still permitted.
  await page.locator('#extra-switch').evaluate(el => el.remove())
  const within = await audit(page, scope, [settingsBaseline])
  expect(within.findings.filter(f => f.disposition === 'baselined')).toHaveLength(1)
  await page.locator('#original-switch').evaluate(el => el.setAttribute('aria-label', 'Named switch'))
  const clean = await audit(page, other, [settingsBaseline])
  const report = matrixFailures(expected, [within, clean], [settingsBaseline])
  expect(report.actualScopes).toEqual(expected)
  expect(report.newFailures).toEqual([])
  expect(report.stale).toEqual([{ issue: settingsBaseline.issue, scope: scopeKey(other) }])
  expect(matrixFailures(expected, [overflow, clean], [settingsBaseline]).newFailures)
    .toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'button-name', target: ['#extra-switch'] })]))
})

for (const { file, rule } of [
  { file: 'target-size.html', rule: 'target-size' },
  { file: 'missing-heading.html', rule: 'page-has-heading-one' }
]) {
  test(`committed policy fixture fails matrix gate for ${rule}`, async ({ page }) => {
    const scope = { screen: 'negative policy fixture', theme: 'paper', viewport: 320 }
    await page.setContent(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'))
    const observation = await audit(page, scope, baseline)
    const report = matrixFailures([scopeKey(scope)], [observation], baseline)
    expect(report.actualScopes).toEqual([scopeKey(scope)])
    expect(report.newFailures).toEqual(expect.arrayContaining([expect.objectContaining({ rule, disposition: 'new' })]))
  })
}

test('report-only roll-up includes AAA and best-practice groups but not gated findings', () => {
  const scope = { screen: 'Sample', viewport: 320, theme: 'ink', readerFont: 'lexend' }
  const finding = { impact: 'minor', target: ['.example'], html: '<p>Example</p>' }
  const observations: Observation[] = [
    { ...scope, findings: [
      { ...finding, rule: 'color-contrast-enhanced', disposition: 'aaa' },
      { ...finding, rule: 'color-contrast-enhanced', disposition: 'aaa' },
      { ...finding, rule: 'some-best-practice', disposition: 'best-practice' },
      { ...finding, rule: 'gated-rule', disposition: 'new' },
      { ...finding, rule: 'known-rule', disposition: 'baselined' }
    ] },
    { ...scope, viewport: 1280, findings: [{ ...finding, rule: 'color-contrast-enhanced', disposition: 'aaa' }] }
  ]
  const expected = [...observations.map(scopeKey), 'paper/320/missing']
  const rollup = renderReportOnly(observations, expected)
  expect(rollup).toContain('2 of 3 scopes audited')
  expect(rollup).toContain('| Sample | 320 | ink | lexend | AAA | color-contrast-enhanced | 2 |')
  expect(rollup).toContain('| Sample | 1280 | ink | lexend | AAA | color-contrast-enhanced | 1 |')
  expect(rollup).toContain('| Sample | 320 | ink | lexend | Best practice | some-best-practice | 1 |')
  expect(rollup).not.toContain('gated-rule')
  expect(rollup).not.toContain('known-rule')
  expect(renderReportOnly([], expected)).toContain('No report-only findings in audited scopes.')
})

test('AAA-only contrast fixture remains green and is visible in the roll-up', async ({ page }, info) => {
  const scope = { screen: 'AAA-only fixture', viewport: 1280, theme: 'paper' }
  await page.setContent(readFileSync(new URL('./fixtures/aaa-only.html', import.meta.url), 'utf8'))
  const observation = await audit(page, scope, baseline)
  expect(matrixFailures([scopeKey(scope)], [observation], baseline).newFailures).toEqual([])
  expect(observation.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ rule: 'color-contrast-enhanced', disposition: 'aaa', target: ['#aaa-only'] })
  ]))
  const report = renderReportOnly([observation], [scopeKey(scope)])
  expect(report).toContain('| AAA-only fixture | 1280 | paper | default | AAA | color-contrast-enhanced | 1 |')
  await info.attach('AAA-only synthetic fixture report', { body: report, contentType: 'text/markdown' })
})

// Reuse the reduced-motion contexts. Add just one default-font desktop
// zoom pass, keeping the extra axe and manual work bounded to 26 screens.
const variants = [
  ...readerFonts.flatMap(readerFont => themes.flatMap(theme => widths.map(viewport => ({
    readerFont, theme, viewport, height: 900, deviceScaleFactor: 1
  })))),
  { readerFont: undefined, theme: 'paper', viewport: desktopZoom.viewport.width,
    height: desktopZoom.viewport.height, deviceScaleFactor: desktopZoom.deviceScaleFactor }
] as const

const expectedScopes = variants.flatMap(({ readerFont, theme, viewport }) =>
  screens.filter(screen => !readerFont || !mapScreens.includes(screen)).map(screen => scopeKey({ screen, theme, viewport, readerFont }))).sort()
const manualScopes = variants.filter(v => !v.readerFont).flatMap(({ theme, viewport }) =>
  screens.map(screen => scopeKey({ screen, theme, viewport }))).sort()

test('zoom adds one complete default-font pass without multiplying the matrix', () => {
  expect(variants.filter(v => v.deviceScaleFactor === 2)).toEqual([
    { theme: 'paper', readerFont: undefined, viewport: 640, height: 450, deviceScaleFactor: 2 }
  ])
  expect(variants).toHaveLength(readerFonts.length * themes.length * widths.length + 1)
  const required = screens.map(screen => `paper/640/${screen}`).sort()
  expect(required).toHaveLength(26)
  expect(required).toEqual(expect.arrayContaining(['paper/640/map diagram', 'paper/640/map list', 'paper/640/map similarity']))
  for (const scopes of [expectedScopes, manualScopes]) {
    expect(scopes.filter(scope => scope.includes('/640/'))).toEqual(required)
  }
  const zoomRows = manualBaseline.filter(row => row.scopes.some(scope => required.includes(scope)))
  for (const row of zoomRows) {
    expect(row.scopes.every(scope => required.includes(scope))).toBe(true)
    expect(row.reason).toContain('200% desktop zoom')
  }
})

test('screen matrix: new violations and stale baseline entries fail', async ({ browser }, info) => {
  test.setTimeout(20 * 60_000)
  const observations: Observation[] = []
  const manualObservations: ManualObservation[] = []
  const errors: string[] = []
  const blocked = new Set<string>()
  mkdirSync('a11y-report', { recursive: true })
  const summary = () => {
    const { missing, stale } = baselineCoverage(expectedScopes, observations, baseline)
    return JSON.stringify({ observations, errors, blockedHosts: [...blocked].sort(), missingScopes: missing, stale }, null, 2)
  }
  const writeReports = () => {
    writeFileSync('a11y-report/axe-summary.json', summary())
    writeFileSync('a11y-report/manual-summary.json', JSON.stringify({ observations: manualObservations, ...manualFailures(manualScopes, manualObservations, manualBaseline) }, null, 2))
    writeFileSync('a11y-report/report-only.md', renderReportOnly(observations, expectedScopes))
  }
  writeReports()
  try {
    for (const { readerFont, theme, viewport, height, deviceScaleFactor } of variants) {
      await test.step(`${readerFont ?? 'default'} / ${theme} / ${viewport}px @ ${deviceScaleFactor}x`, async () => {
        const context = await browser.newContext({ viewport: { width: viewport, height }, deviceScaleFactor, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' })
        const mock = await mockApp(context, theme, true, { readerFont, startAnonymous: true })
        const page = await context.newPage()
        page.setDefaultTimeout(8_000)
        page.on('pageerror', error => errors.push(`${readerFont ?? 'default'}/${theme}/${viewport}: ${error.message}`))
        const capture = async (screen: string, ready: () => Promise<unknown>) => {
          await test.step(screen, async () => {
            await ready()
            await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
            if (readerFont) await expect(page.locator('html')).toHaveAttribute('data-reader-font', readerFont)
            else await expect(page.locator('html')).not.toHaveAttribute('data-reader-font', /.+/)
            await expect(page.locator('.feature-error')).toHaveCount(0)
            await page.evaluate(() => document.fonts.ready.then(() => undefined))
            expect.soft(await page.evaluate(() => [...document.fonts]
              .filter(face => face.status === 'error').map(face => ({ family: face.family, style: face.style, unicodeRange: face.unicodeRange }))),
            `FontFace errors in ${theme}/${viewport}/${screen}`).toEqual([])
            observations.push(await audit(page, { screen, theme, viewport, readerFont }, readerFont ? [] : baseline))
            if (!readerFont) {
              const motion = await auditMotion(page)
              const spacing = await auditSpacing(page)
              const focus = await auditFocus(page)
              manualObservations.push({ scope: scopeKey({ screen, theme, viewport }), findings: [...motion, ...spacing, ...focus] })
            }
            writeReports()
            mock.assertMocked()
          })
        }
        const go = async (path: string) => { await page.goto(`http://127.0.0.1:4178/#/${path}`) }
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const heading = (name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
        const toolbar = page.getByRole('toolbar', { name: 'Passage actions' })
        const openPassage = async () => {
          await page.getByRole('button', { name: 'Select verse 1', exact: true }).press('Shift+F10')
          await expect(toolbar).toBeVisible()
        }
        try {
          await go('read/WEB/Gen/1')
          await assertSignInReady(page)
          await expect(page.locator('html')).toHaveAttribute('data-theme', 'paper')
          await expect(page.locator('html')).not.toHaveAttribute('data-reader-font', /.+/)
          const restoreAppearance = await applySignInAppearance(page, theme, readerFont)
          try {
            await capture('sign-in', () => assertSignInReady(page))
          } finally {
            await restoreAppearance()
          }
          await page.getByLabel('Username', { exact: true }).fill('Audit reader')
          await page.getByLabel('Password', { exact: true }).fill('fixture temporary')
          await button('Sign in').click()
          await capture('temporary password', () => heading('Choose a new password'))
          await page.getByLabel('Temporary password').fill('fixture temporary')
          await page.getByLabel('New password', { exact: true }).fill('fixture new password')
          await page.getByLabel('Confirm new password').fill('fixture new password')
          await button('Save new password').click()
          await capture('setup 1', () => expect(page.locator('#setup-translation')).toBeVisible())
          await button('Next').click()
          await capture('setup 2', () => heading('Text size and font'))
          await button('Next').click()
          await capture('setup 3', () => expect(page.locator('#setup-voice')).toBeVisible())
          await button('Finish and read').click()
          await capture('reader chapter', async () => {
            await heading('Genesis 1')
            await expect(page.locator('.verse')).toHaveCount(3)
            await expect(page.locator('.noteref')).toHaveCount(2)
            await expect(page.locator('.verse-note-marker')).toBeVisible()
            await expect(page.locator('.verse[data-verse="2"]')).toHaveClass(/is-highlighted/)
          })
          await page.locator('[aria-controls="reader-book-picker"]').click()
          await capture('book picker', () => expect(page.locator('.chapter-cell.active')).toBeVisible())
          if (!await page.locator('.chapter-cell.active').isVisible()) await page.locator('[aria-controls="reader-book-picker"]').click()
          await page.locator('.chapter-cell.active').hover()
          await capture('active chapter hover', () => expect(page.locator('.chapter-cell.active:hover')).toBeVisible())
          await page.keyboard.press('Escape')
          await page.locator('[aria-controls="reader-translation-picker"]').click()
          await capture('translation picker', () => expect(page.locator('.trans-item')).toBeVisible())
          await page.keyboard.press('Escape')
          await openPassage()
          await capture('passage actions', () => expect(toolbar).toBeVisible())
          if (!await toolbar.isVisible()) await openPassage()
          await toolbar.getByRole('button', { name: 'Connections' }).click()
          await capture('connections', () => expect(page.locator('.connections-panel')).toContainText('Genesis 1:3'))
          await go('read/WEB/Gen/1')
          await page.reload()
          await heading('Genesis 1')
          await openPassage()
          await toolbar.getByRole('button', { name: 'Note', exact: true }).click()
          await page.getByRole('textbox', { name: 'Note body' }).fill('A fixture note.')
          await capture('note composer', () => expect(button('Save note')).toBeEnabled())
          await page.reload()
          await heading('Genesis 1')
          await button('Study partner').click()
          await capture('study partner', () => expect(page.locator('#study-partner-title')).toBeVisible())
          await page.locator('#study-partner .close-partner').click()
          await go('settings')
          await capture('settings', () => expect(page.locator('button.toggle[role="switch"]').first()).toBeVisible())
          await go('library')
          await capture('library', () => expect(page.locator('.source-card')).toHaveCount(3))
          await page.locator('.source-card').filter({ hasText: 'King James Version' }).getByRole('button', { name: 'Details' }).click()
          await capture('library available details', () => expect(page.getByRole('dialog')).toContainText('King James Version'))
          await button('Close details').click()
          await page.locator('.source-card').filter({ hasText: 'Book of Enoch' }).getByRole('button', { name: 'Details' }).click()
          await capture('library installed details', () => expect(page.getByRole('dialog')).toContainText('Book of Enoch'))
          await button('Close details').click()
          await go('search')
          const query = page.getByRole('textbox', { name: 'Search words or phrases' })
          await expect(button('By meaning')).toBeEnabled()
          await query.fill('light')
          await query.press('Enter')
          await capture('search exact', () => expect(page.locator('.count')).toContainText('Showing 2 results'))
          await button('By meaning').click()
          await capture('search meaning', async () => {
            await expect(page.locator('.count')).toContainText('top 50 corpus matches')
            await expect(page.locator('.status[role="status"]')).toContainText('Ready · Last rebuild failed: Fixture rebuild failed.')
            await expect(page.locator('.status[role="status"]')).toContainText('Exact-word search does not use the semantic index.')
          })
          await page.locator('.result').filter({ hasText: 'Enoch chapter 1' }).click()
          await capture('general book reader', async () => {
            await expect(page.getByRole('heading', { name: 'Enoch chapter 1' })).toBeVisible()
            await expect(page.getByRole('button', { name: /^Next entry/ })).toBeEnabled()
          })
          await button('Close book').click()
          await go('journal')
          await page.locator('.item').filter({ hasText: 'Creation reflection' }).click()
          await capture('journal', () => expect(page.locator('.title-input')).toHaveValue('Creation reflection'))
          await go('settings')
          await page.getByRole('switch', { name: 'Bible in a year' }).click()
          await go('plan')
          await capture('plan', async () => {
            await heading('Reading plan')
            await expect(button('Open Genesis 1')).toBeEnabled()
            await expect(page.locator('.cell')).toHaveCount(365)
          })
          await go('read/WEB/Gen/1')
          await heading('Genesis 1')
          await go('study')
          await capture('study', async () => {
            await heading('Genesis 1:1')
            await expect(page.locator('.cp-list.page .cp-verse')).toContainText('In the beginning, God created the heavens and the earth.')
          })
          // #313 extends the original theme/viewport scope at the default
          // reader font; existing screens retain all four font variants.
          if (!readerFont) {
            await go('map')
            await capture('map diagram', async () => {
              await heading('The cross-link map')
              await expect(page.getByRole('img', { name: /Cross-reference arcs/ })).toBeVisible()
              await expect(page.locator('.axis-node')).toHaveCount(66)
              await expect(page.getByRole('checkbox', { name: /Colour and filter/ })).toBeEnabled()
            })
            await button('Show accessible list').click()
            await capture('map list', () => expect(page.locator('ul.link-list li')).toHaveCount(4))
            await button('Show arc diagram').click()
            await page.getByRole('checkbox', { name: /Colour and filter/ }).check()
            await capture('map similarity', async () => {
              await expect(page.getByRole('slider')).toBeVisible()
              const axis = page.locator('button.axis-node')
              await expect(axis).toHaveCount(66)
              // At 320px the axis straddles the fold and axe misses undersized targets.
              await axis.first().scrollIntoViewIfNeeded()
              await expect(axis.first()).toBeInViewport({ ratio: 1 })
            })
          }
        } catch (error) {
          errors.push(`${readerFont ?? 'default'}/${theme}/${viewport}: ${String(error)}`)
        } finally {
          try { mock.assertMocked() } catch (error) { errors.push(String(error)) }
          for (const host of mock.blocked) blocked.add(host)
          await context.close()
        }
      })
    }
  } finally {
    writeReports()
    await info.attach('report-only.md', { path: 'a11y-report/report-only.md', contentType: 'text/markdown' })
    await info.attach('manual-summary.json', { path: 'a11y-report/manual-summary.json', contentType: 'application/json' })
    await info.attach('axe-summary.json', { path: 'a11y-report/axe-summary.json', contentType: 'application/json' })
  }
  const { missing, stale, actualScopes, newFailures } = matrixFailures(expectedScopes, observations, baseline)
  const coverageMessage = `All ${expectedScopes.length} required screen/appearance scopes must be audited exactly once`
    + (missing.length ? `; ${missing.length} missing scopes (theme/viewport/screen; first ${Math.min(8, missing.length)}): ${missing.slice(0, 8).join(', ')}. Stale-row checking was skipped because the audit was incomplete.` : '')
  const manual = manualFailures(manualScopes, manualObservations, manualBaseline)
  expect.soft(manualObservations.map(o => o.scope).sort(), 'Manual audit scope coverage').toEqual(manualScopes)
  expect.soft(manual.newFailures, 'New motion, focus and text-spacing violations').toEqual([])
  if (manual.stale !== null) expect.soft(manual.stale, 'Resolved manual baseline findings must be removed').toEqual([])
  expect.soft(actualScopes, coverageMessage).toEqual(expectedScopes)
  expect.soft(errors, 'Screen setup and route mocks').toEqual([])
  expect.soft([...blocked].sort(), 'Third-party hosts requested during the audit').toEqual([])
  expect.soft(newFailures, 'New accessibility violations').toEqual([])
  if (stale !== null) expect(stale, 'Stale baseline scopes — prune resolved tuples').toEqual([])
})
