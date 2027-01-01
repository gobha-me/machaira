import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { Window, type Node as ModelNode } from 'happy-dom'
import { manualFailures } from './manualChecks'
import { auditBodyText, inspectBodyText } from './bodyTextChecks'
import type { CatalogPayload } from '../../services/api'
import { mockApp, widths } from './fixtures/app'

const transformFixture = readFileSync(new URL('./fixtures/body-text-transform.html', import.meta.url), 'utf8')

async function findingRulesAndNodes(page: Page) {
  return (await auditBodyText(page)).map(({ rule, node }) => ({ rule, node }))
}

function modeledCutoffPage(dom: Window, pseudoSelector: string, transformedPseudo: string, missingRange: ModelNode[] = []): Page {
  // The layout and native strings are model inputs. The detector runs its real page callback.
  const rects = [{ width: 10, height: 12 }]
  const createRange = dom.document.createRange.bind(dom.document)
  Object.defineProperty(dom.document, 'createRange', {
    value: () => {
      const range = createRange()
      return Object.assign(range, { getClientRects: () => missingRange.includes(range.startContainer) ? [] : rects })
    }
  })
  for (const el of dom.document.querySelectorAll('p, span, em')) {
    Object.defineProperty(el, 'getClientRects', { value: () => rects })
  }
  return {
    evaluate: async (callback: (measure: string[]) => unknown, measure: string[]) => runInNewContext(
      `(${callback.toString()})(measure)`,
      {
        document: dom.document, Text: dom.Text, Element: dom.Element, HTMLElement: dom.HTMLElement,
        HTMLBRElement: dom.HTMLBRElement, CSS: dom.CSS, measure,
        getComputedStyle: (el: HTMLElement, pseudo?: string) => ({
          display: el.style.display || (el.matches('span, em') ? 'inline' : 'block'), cssFloat: 'none', position: 'static',
          visibility: 'visible', contentVisibility: 'visible', opacity: '1', whiteSpaceCollapse: 'collapse',
          fontSize: el.localName === 'body' ? '16px' : '12px',
          lineHeight: el.localName === 'body' ? '24px' : '18px', textAlign: 'start',
          textTransform: pseudo === transformedPseudo && el.matches(pseudoSelector)
            ? 'uppercase' : el.style.textTransform || 'none'
        })
      }
    )
  } as unknown as Page
}

function requireSyntheticCutoff(
  result: Awaited<ReturnType<typeof inspectBodyText>>, node: string, pseudo: '::first-letter' | '::first-line'
) {
  const measured = result.measurements?.find(row => row.node === node)
  // Chromium's original innerText can include or omit pseudo casing in these synthetic boundary rows.
  if (!measured || (measured.graphemes !== 19 && measured.graphemes !== 20)) {
    const reason = result.indeterminate.find(row => row.node === node)?.reason
    throw new Error(`Unexpected ${pseudo} cutoff count for ${node}: expected 19 or 20 owned graphemes, got ${measured?.graphemes ?? 'no measurement'}${reason ? ` (${reason})` : ''}`)
  }
  return measured
}

test('checks visible own text at 20 graphemes across element types', async ({ page }) => {
  await page.setContent(`<body style="font: 16px/1.5 serif">
    <div id="at-limit" style="font-size: 15px">12345678901234567890</div>
    <small id="small" style="font-size: 12px">A longer explanation.</small>
    <ul><li id="list" style="font-size: 14px">A list item with prose.</li></ul>
    <p id="split" style="font-size: 14px">1234567890<!-- split -->1234567890</p>
    <div id="parent" style="font-size: 14px">
      1234567890123456789<span id="child">Long text styled by the child.</span>
    </div>
    <div hidden><p style="font-size: 10px">Hidden prose is not displayed.</p></div>
    <div style="visibility: hidden"><p style="font-size: 10px">Invisible prose is not displayed.</p></div>
    <div style="visibility: hidden"><p id="visibility-override" style="visibility: visible; font-size: 14px">This child can still be read.</p></div>
    <div style="opacity: 0"><p style="font-size: 10px">Transparent prose is not displayed.</p></div>
    <div style="content-visibility: hidden"><p style="font-size: 10px">Skipped prose is not displayed.</p></div>
    <h2><span style="font-size: 10px">A heading with a long label.</span></h2>
    <button style="font-size: 10px">A button with a long label.</button>
    <p class="sr-only" style="font-size: 10px">Screen reader announcement.</p>
  </body>`)
  expect(await findingRulesAndNodes(page)).toEqual([
    { rule: 'font-size', node: '#at-limit' },
    { rule: 'font-size', node: '#small' },
    { rule: 'font-size', node: '#list' },
    { rule: 'font-size', node: '#split' },
    { rule: 'font-size', node: '#child' },
    { rule: 'font-size', node: '#visibility-override' }
  ])
})

test('short paragraph labels pass even with label typography', async ({ page }) => {
  await page.setContent(`<body style="font: 16px/1.5 serif">
    <p style="font-size: 12px; line-height: 1.2; text-transform: uppercase">
      1234567890<span>!</span>123456789
    </p>
  </body>`)
  expect(await findingRulesAndNodes(page)).toEqual([])
})

test('counts displayed graphemes and CSS-preserved whitespace at 19 and 20', async ({ page }) => {
  await page.setContent(`<style>
    body { font: 16px/1.5 monospace; }
    p { font-size: 12px; }
  </style><body>
    <p>123456789𐐷123456789</p>
    <p>123456789e<!-- accents may span direct text nodes -->&#769;123456789</p>
    <p>123456789👩‍💻123456789</p>
    <p id="unicode-at-limit">1234567890e&#769;123456789</p>
    <p>123456789  123456789</p>
    <p id="nbsp">123456789&nbsp;&nbsp;123456789</p>
    <p id="pre-wrap" style="white-space: pre-wrap">123456789  123456789</p>
    <p id="break-spaces" style="white-space: break-spaces">123456789012345678  </p>
    <p style="white-space: pre">1234567890
123456789</p>
    <p>1234567890<br>123456789</p>
    <p id="around-child">123456789 <span>!</span> 123456789</p>
    <p>123456789 <span hidden>!</span> 123456789</p>
  </body>`)
  expect(await findingRulesAndNodes(page)).toEqual([
    { rule: 'font-size', node: '#unicode-at-limit' },
    { rule: 'font-size', node: '#nbsp' },
    { rule: 'font-size', node: '#pre-wrap' },
    { rule: 'font-size', node: '#break-spaces' },
    { rule: 'font-size', node: '#around-child' }
  ])
})

test('CSS text transformations use the displayed 20-grapheme cutoff', async ({ page }) => {
  await page.setContent(transformFixture)
  const expansion = page.locator('#upper-at')
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  expect(Array.from(graphemes.segment((await expansion.textContent())!))).toHaveLength(19)
  expect(await expansion.innerText()).toBe('123456789SS123456789')
  expect(await page.locator('#turkish-upper-at').innerText()).toBe('1234567890İ123456789')
  expect(await page.locator('#turkish-lower-at').innerText()).toBe('1234567890ı123456789')
  expect(await page.locator('#mixed-greek-at').innerText()).toBe('123456789ος!123456789')

  const uppercaseFindings = (...ids: string[]) => ids
    .flatMap(id => [{ rule: 'font-size', node: `#${id}` }, { rule: 'text-transform', node: `#${id}` }])
  expect(await findingRulesAndNodes(page)).toEqual([
    ...uppercaseFindings('upper-at', 'upper-over', 'collapsed-at', 'preserved-at', 'split-at', 'mixed-at', 'mixed-context'),
    { rule: 'font-size', node: '#mixed-accent-short > span' },
    { rule: 'text-transform', node: '#mixed-accent-short > span' },
    ...uppercaseFindings('mixed-han-at', 'mixed-collapse-at', 'mixed-preserve-at', 'mixed-separated-at'),
    { rule: 'font-size', node: '#mixed-greek-at' },
    { rule: 'font-size', node: '#turkish-upper-at' },
    { rule: 'text-transform', node: '#turkish-upper-at' },
    { rule: 'font-size', node: '#turkish-lower-at' },
    { rule: 'font-size', node: '#capitalize-at' },
    ...uppercaseFindings('selector-at', 'layout-at', 'layout-hidden-at', 'layout-transparent-at'),
    { rule: 'font-size', node: '#source-separated-at' },
    { rule: 'font-size', node: '#source-zero-flow-root-at' },
    { rule: 'font-size', node: '#source-tab-preserved-at' },
    { rule: 'font-size', node: '#foreign-at' }
  ])
  expect(await page.locator('#mixed-greek-at').innerText()).toBe('123456789ος!123456789')
})

test('modeled first-letter sharp-S expansion covers both short source paths and descendant ownership', async () => {
  const dom = new Window()
  try {
    dom.document.write(transformFixture)
    dom.document.body.innerHTML = dom.document.getElementById('sharp-s-ownership-fixture')!.innerHTML
    const owners = ['first-letter-raw-short', 'first-letter-source-short', 'first-letter-descendant']
      .map(id => dom.document.getElementById(id)!)
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    expect(owners.map(el => el.textContent!.length)).toEqual([19, 20, 19])
    expect(owners.map(el => Array.from(segmenter.segment(el.textContent!)).length)).toEqual([19, 19, 19])

    const page = modeledCutoffPage(dom, '.first-letter-cutoff', '::first-letter')

    for (const [prefix, expected] of [
      ['ß', []],
      ['SS', owners.map(el => ({ rule: 'font-size', node: '#' + el.id }))]
    ] as const) {
      for (const el of owners) {
        Object.defineProperty(el, 'innerText', { value: el.textContent!.replace('ß', prefix), configurable: true })
      }
      expect(await findingRulesAndNodes(page)).toEqual(expected)
    }
  } finally {
    await dom.happyDOM.close()
  }
})

for (const { pseudo, from, to } of [
  { pseudo: '::first-letter', from: 'ﬃ', to: 'FFI' },
  { pseudo: '::first-line', from: 'aßß', to: 'ASSSS' }
] as const) {
  test(`modeled ${pseudo} 19-to-21 expansion is detected and rejected by the synthetic cutoff`, async () => {
    const dom = new Window()
    try {
      dom.document.write(transformFixture)
      dom.document.body.innerHTML = dom.document.getElementById('modeled-cutoff-rejection-fixture')!.innerHTML
      const node = '#' + pseudo.slice(2) + '-over'
      const owner = dom.document.querySelector(node)!
      // Install only this row so any finding comes from the modeled pseudo.
      dom.document.body.replaceChildren(owner)
      const source = owner.textContent!
      expect(source.startsWith(from)).toBe(true)
      const displayed = to + source.slice(from.length)
      const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      expect([source, displayed].map(text => [...segmenter.segment(text)].length)).toEqual([19, 21])
      Object.defineProperty(owner, 'innerText', { value: displayed })
      const page = modeledCutoffPage(dom, node, pseudo)
      expect(await findingRulesAndNodes(page)).toEqual([{ rule: 'font-size', node }])
      const result = await inspectBodyText(page, [node])
      expect(result.indeterminate).toEqual([])
      expect(result.measurements).toEqual([expect.objectContaining({
        node, graphemes: 21, source: 'native', ordinaryTransform: 'none',
        pseudoReads: expect.arrayContaining([{ origin: node, originTransform: 'none', pseudo, transform: 'uppercase' }])
      })])
      expect(() => requireSyntheticCutoff(result, node, pseudo))
        .toThrow(`Unexpected ${pseudo} cutoff count for ${node}: expected 19 or 20 owned graphemes, got 21`)
    } finally {
      await dom.happyDOM.close()
    }
  })
}

test('pinned Chromium measures the synthetic first-letter and first-line cutoffs', async ({ page }, info) => {
  await page.setContent(transformFixture)
  const fixture = await page.locator('#native-cutoff-fixture').innerHTML()
  await page.setContent(`<!doctype html><html lang="en">${fixture}</html>`)
  const result = await inspectBodyText(page, [
    '#ordinary-owner', '#explicit-owner', '#line-only', '#neutral-letter', '#neutral-short-digits',
    '#neutral-digits', '#child-first', '#later-line-owner', '#later-block-owner'
  ])
  await info.attach('Owned grapheme cutoffs', { body: JSON.stringify(result), contentType: 'application/json' })

  const cutoffs = [
    { node: '#explicit-owner', origin: '#explicit', pseudo: '::first-letter', transform: 'lowercase',
      ordinaryTransform: 'uppercase', atTwenty: ['font-size', 'text-transform'] },
    { node: '#line-only', origin: '#line-only', pseudo: '::first-line', transform: 'uppercase',
      ordinaryTransform: 'none', atTwenty: ['font-size'] }
  ] as const
  for (const { node, origin, pseudo, transform, ordinaryTransform, atTwenty } of cutoffs) {
    const measured = requireSyntheticCutoff(result, node, pseudo)
    expect(measured, `${pseudo} measured owner ${node}`).toMatchObject({ source: 'native', ordinaryTransform })
    expect(measured.pseudoReads, `Original ${origin}${pseudo} computed transform for ${node}`)
      .toContainEqual({ origin, originTransform: 'none', pseudo, transform })
    expect(result.findings.filter(row => row.node === node).map(row => row.rule), `${pseudo} findings for ${node}`)
      .toEqual(measured.graphemes === 19 ? [] : atTwenty)
  }

  const ordinary = result.measurements?.find(row => row.node === '#ordinary-owner')
  expect(ordinary?.ordinaryTransform).toBe('uppercase')
  expect(ordinary?.pseudoReads).toEqual(expect.arrayContaining(
    ['::first-letter', '::first-line'].map(pseudo => ({ origin: '#ordinary', originTransform: 'none', pseudo, transform: 'none' }))
  ))
  const isControl = ({ node }: { node: string }) => !cutoffs.some(cutoff => node === cutoff.node)
  expect(result.measurements?.filter(isControl).map(({ node, graphemes, source }) => ({ node, graphemes, source }))).toEqual([
    { node: '#ordinary-owner', graphemes: 20, source: 'native' },
    { node: '#neutral-letter', graphemes: 1, source: 'source' },
    { node: '#neutral-short-digits', graphemes: 19, source: 'source' },
    { node: '#neutral-digits', graphemes: 20, source: 'source' },
    { node: '#child-first', graphemes: 19, source: 'source' },
    { node: '#later-line-owner', graphemes: 19, source: 'source' },
    { node: '#later-block-owner', graphemes: 19, source: 'source' }
  ])
  expect(result.indeterminate).toEqual([])
  expect(result.findings.filter(isControl)).toEqual([
    { rule: 'font-size', node: '#ordinary-owner', value: '12px' },
    { rule: 'text-transform', node: '#ordinary-owner', value: 'uppercase' },
    { rule: 'font-size', node: '#neutral-digits', value: '12px' },
    { rule: 'text-align', node: '#neutral-digits', value: 'justify' }
  ])
})

test('a zero-area flow-root separates owned graphemes across inline runs', async ({ page }) => {
  await page.setContent(transformFixture)
  const boxes = await page.locator('[id^="source-zero-"] > span').evaluateAll(elements => elements.map(el => {
    const rects = Array.from(el.getClientRects())
    return {
      display: getComputedStyle(el).display,
      hasBox: rects.length > 0,
      hasArea: rects.some(rect => rect.width > 0 && rect.height > 0)
    }
  }))
  expect(boxes[0]).toEqual({ display: 'flow-root', hasBox: true, hasArea: false })
  expect(boxes[1]).toEqual({ display: 'none', hasBox: false, hasArea: false })
  expect(boxes[2]).toMatchObject({ display: 'inline', hasArea: false })
  const { findings } = await inspectBodyText(page)
  expect(findings.filter(({ node }) => node.startsWith('#source-zero-'))).toEqual([
    { rule: 'font-size', node: '#source-zero-flow-root-at', value: '12px' }
  ])
})

test('a measured preserved tab breaks a grapheme before a combining mark', async ({ page }) => {
  await page.setContent(transformFixture)
  const tabs = await page.locator('[id^="source-tab-"]').evaluateAll(elements => elements.map(el => {
    const text = el.firstChild as Text
    const offset = text.data.indexOf('\t')
    const range = document.createRange()
    range.setStart(text, offset)
    range.setEnd(text, offset + 1)
    return {
      collapse: getComputedStyle(el).whiteSpaceCollapse,
      hasArea: Array.from(range.getClientRects()).some(rect => rect.width > 0 && rect.height > 0)
    }
  }))
  expect(tabs).toEqual([{ collapse: 'preserve', hasArea: true }, { collapse: 'collapse', hasArea: true }])
  const { findings } = await inspectBodyText(page)
  expect(findings.filter(({ node }) => node.startsWith('#source-tab-'))).toEqual([
    { rule: 'font-size', node: '#source-tab-preserved-at', value: '12px' }
  ])
})

test('reads selector-sensitive casing and layout in the original DOM', async ({ page }) => {
  await page.setContent(transformFixture)
  const guard = await page.evaluateHandle(() => {
    const allNodes = () => {
      const walker = document.createTreeWalker(document, NodeFilter.SHOW_ALL)
      const nodes: Node[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node)
      return nodes
    }
    const snapshot = () => {
      const range = document.createRange()
      const ownedSpaceWidth = (id: string) => {
        const text = document.getElementById(id)!.firstChild as Text
        range.setStart(text, text.length - 1)
        range.setEnd(text, text.length)
        return Array.from(range.getClientRects()).reduce((total, rect) => total + rect.width, 0)
      }
      const selection = document.getSelection()
      return {
        markup: document.documentElement.outerHTML,
        transform: ['selector-at', 'selector-under', 'selector-original-span']
          .map(id => getComputedStyle(document.getElementById(id)!).textTransform),
        display: ['layout-at', 'layout-block-under'].map(id => getComputedStyle(document.querySelector(`#${id} > em`)!).display),
        whitespace: ['layout-at', 'layout-block-under'].map(ownedSpaceWidth),
        text: ['selector-at', 'selector-under', 'selector-original-span', 'layout-child-space-under']
          .map(id => document.getElementById(id)!.innerText),
        activeElement: document.activeElement,
        selection: [selection?.anchorNode, selection?.anchorOffset, selection?.focusNode, selection?.focusOffset, selection?.rangeCount]
      }
    }
    const nodes = allNodes()
    const before = snapshot()
    const mutations: string[] = []
    const record = (records: MutationRecord[]) => mutations.push(...records.map(record => record.type))
    const observer = new MutationObserver(record)
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    let selectionChanges = 0
    document.addEventListener('selectionchange', () => selectionChanges++)
    return {
      finish() {
        record(observer.takeRecords())
        observer.disconnect()
        const after = snapshot()
        const current = allNodes()
        return {
          before: { transform: before.transform, display: before.display, whitespace: before.whitespace, text: before.text },
          sameMarkup: after.markup === before.markup,
          sameNodes: current.length === nodes.length && current.every((node, index) => node === nodes[index]),
          sameStyleAndLayout: JSON.stringify([after.transform, after.display, after.whitespace, after.text]) ===
            JSON.stringify([before.transform, before.display, before.whitespace, before.text]),
          sameFocusAndSelection: after.activeElement === before.activeElement &&
            before.selection.every((value, index) => value === after.selection[index]),
          mutations,
          selectionChanges
        }
      }
    }
  })
  const result = await inspectBodyText(page)
  const proof = await guard.evaluate(value => value.finish())
  expect(result.indeterminate).toEqual([])
  expect(result.findings.filter(({ node }) => /#(?:selector|layout)-/u.test(node)).map(({ rule, node }) => ({ rule, node })))
    .toEqual(['selector-at', 'layout-at', 'layout-hidden-at', 'layout-transparent-at']
      .flatMap(id => [{ rule: 'font-size', node: `#${id}` }, { rule: 'text-transform', node: `#${id}` }]))
  expect(proof.before.transform).toEqual(['uppercase', 'uppercase', 'none'])
  expect(proof.before.display).toEqual(['inline', 'block'])
  expect(proof.before.whitespace[0]).toBeGreaterThan(0)
  expect(proof.before.whitespace[1]).toBe(0)
  expect(proof.before.text).toEqual([
    '123456789SS!123456789', '12345678SS!123456789', '123456789ß!123456789', '1234567890123456789 !'
  ])
  expect(proof).toMatchObject({
    sameMarkup: true, sameNodes: true, sameStyleAndLayout: true,
    sameFocusAndSelection: true, mutations: [], selectionChanges: 0
  })
})

test('unresolved transformed ownership blocks the audit with a separate diagnostic', async ({ page }) => {
  await page.setContent(`<body style="font: 16px/1.5 monospace">
    <p id="ambiguous" style="font-size: 12px; text-transform: uppercase">123456789A&#769;<em>A</em>123456789</p>
    <div id="contents" style="display: contents; font-size: 12px; text-transform: uppercase">123456789ß123456789</div>
    <svg width="400" height="40">
      <text id="foreign" x="0" y="20" style="font-size: 12px; text-transform: uppercase">123456789ß123456789</text>
    </svg>
    <p id="known" style="font-size: 12px">12345678901234567890</p>
  </body>`)
  expect(await inspectBodyText(page)).toEqual({
    findings: [{ rule: 'font-size', node: '#known', value: '12px' }],
    indeterminate: [
      { node: '#ambiguous', reason: 'child text has an ambiguous position in native innerText' },
      { node: '#contents', reason: 'element has no box for a native innerText read' },
      { node: '#foreign', reason: 'transformed foreign text has no native innerText' }
    ]
  })
  await expect(auditBodyText(page)).rejects.toThrow(/Indeterminate displayed own body-text cutoff: #ambiguous .*#contents .*#foreign/u)
})

test('first-letter ownership rejects ambiguity at the cutoff and passes determinate short owners', async ({ page }) => {
  await page.setContent(`<style>
    p { font: 12px/18px monospace; }
    #accent::first-letter, #punctuation::first-letter, #ambiguous::first-letter { text-transform: uppercase; }
  </style>
    <p id="accent">é<b><i>A</i></b></p>
    <p id="punctuation">x!<b><i>A</i></b></p>
    <p id="ordinary-parent" style="text-transform: uppercase">
      <span id="reset-owner" style="text-transform: none">ß1234567890123456789<b><i>A</i></b></span>
    </p>
    <p id="ambiguous">ßA<em>A</em>12345678901234567</p>
    <p id="known">12345678901234567890</p>`)
  expect(await inspectBodyText(page)).toEqual({
    findings: [
      { rule: 'font-size', node: '#reset-owner', value: '12px' },
      { rule: 'font-size', node: '#known', value: '12px' }
    ],
    indeterminate: [{
      node: '#ambiguous', reason: expect.stringMatching(/::first-letter.*cutoff: child text has an ambiguous position/u)
    }]
  })
  await expect(auditBodyText(page)).rejects.toThrow(/#ambiguous \(.*child text has an ambiguous position/u)
})

async function expectRepeatedAnchorCounts(page: Page) {
  const owners = ['#repeated-under', '#repeated-at', '#repeated-over', '#unique-at']
  const result = await inspectBodyText(page, owners)
  expect(result.indeterminate).toEqual([])
  expect(result.measurements?.map(({ node, graphemes, source }) => ({ node, graphemes, source }))).toEqual([
    { node: '#repeated-under', graphemes: 19, source: 'source' },
    { node: '#repeated-at', graphemes: 20, source: 'source' },
    { node: '#repeated-over', graphemes: 21, source: 'source' },
    { node: '#unique-at', graphemes: 20, source: 'native' }
  ])
  for (const row of result.measurements ?? []) {
    expect(row.pseudoReads).toContainEqual({
      origin: row.node, originTransform: 'none', pseudo: '::first-letter', transform: 'uppercase'
    })
  }
  const findings = owners.slice(1).map(node => ({ rule: 'font-size', node, value: '12px' }))
  expect(result.findings).toEqual(findings)
  expect(await auditBodyText(page)).toEqual(findings)
}

test('visible inline repeated anchors retain the exact 19, 20 and 21 owner cutoffs', async ({ page }) => {
  await page.setContent(transformFixture)
  const fixture = await page.locator('#repeated-anchor-fixture').innerHTML()
  await page.setContent(`<!doctype html><html lang="en">${fixture}</html>`)
  await expectRepeatedAnchorCounts(page)
})

test('modeled repeated anchors retain exact owner cutoffs in both first-letter readings', async () => {
  const dom = new Window()
  try {
    dom.document.write(transformFixture)
    dom.document.body.innerHTML = dom.document.getElementById('repeated-anchor-fixture')!.innerHTML
    const page = modeledCutoffPage(dom, 'p', '::first-letter')
    for (const prefix of ['a', 'A']) {
      for (const owner of dom.document.querySelectorAll('p')) {
        const child = owner.querySelector('em')!
        Object.defineProperty(child, 'innerText', { value: child.textContent!, configurable: true })
        Object.defineProperty(owner, 'innerText', {
          value: prefix + owner.textContent!.slice(1), configurable: true
        })
      }
      await expectRepeatedAnchorCounts(page)
    }
  } finally {
    await dom.happyDOM.close()
  }
})

test('modeled repeated anchors preserve proof failures and missing measurements', async () => {
  const own = 'a'.repeat(20)
  const html = `<p id="target">${own}<em>a</em></p>`
  const ambiguity = 'child text has an ambiguous position in native innerText'
  const whitespace = 'native own whitespace disagrees with original range geometry'
  for (const { markup = html, displayed = own + 'a', anchor = 'a', missing, reason } of [
    { markup: `<p id="target">ß${own.slice(2)}<em>a</em></p>`, displayed: 'SS' + own.slice(1), reason: ambiguity },
    { anchor: '', reason: 'rendered child has no native text anchor' },
    { anchor: 'b', reason: 'child text does not align with native innerText' },
    { missing: 'child', reason: 'rendered child has no native text anchor' },
    { displayed: own + ' a', reason: whitespace },
    { markup: '<p id="target">aaaaaaaaaa <em>a</em>aaaaaaaaa</p>',
      displayed: 'aaaaaaaaaaa aaaaaaaaa', reason: whitespace },
    { displayed: own.slice(1) + 'ba', reason: 'native own text disagrees with the original measured frame' },
    { markup: `<p id="target">${own}<!-- missing range -->b<em>a</em></p>`,
      missing: 'split', reason: 'native own text disagrees with original range geometry' },
    { markup: html.replace('<em>', '<em style="display: inline-flex">'),
      reason: 'child contribution cannot be isolated in native innerText' },
    { markup: html.replace('<p ', '<p lang="tr" '), reason: ambiguity },
    { missing: 'owner' }
  ]) {
    const dom = new Window()
    try {
      dom.document.body.innerHTML = markup
      const owner = dom.document.getElementById('target')!
      const child = owner.querySelector('em')!
      Object.defineProperty(owner, 'innerText', { value: displayed })
      Object.defineProperty(child, 'innerText', { value: anchor })
      const missingRange = missing === 'child' ? [child.firstChild!]
        : missing === 'split' ? [owner.childNodes[2]!]
          : missing === 'owner' ? [owner.firstChild!] : []
      const page = modeledCutoffPage(dom, '#target', '::first-letter', missingRange)
      const result = await inspectBodyText(page, ['#target'])
      const diagnostic = `::first-letter cutoff: ${reason}`
      expect(result).toEqual({
        findings: [], measurements: [],
        indeterminate: reason ? [{ node: '#target', reason: diagnostic }] : []
      })
      if (reason) await expect(auditBodyText(page)).rejects.toThrow(`#target (${diagnostic})`)
      else expect(await auditBodyText(page)).toEqual([])
    } finally {
      await dom.happyDOM.close()
    }
  }
})

test('case-invariant owned runs preserve exact counts across the cutoff and abstain outside the proof', async ({ page }) => {
  await page.setContent(transformFixture)
  const fixture = await page.locator('#owned-count-invariant-fixture').innerHTML()
  await page.setContent(`<!doctype html><html lang="en">${fixture}</html>`)
  const sourceCounts = [
    ['#accent-under', 19], ['#accent-at', 20], ['#punctuation-over', 21], ['#decomposed-under', 19],
    ['#accent-space-under', 19], ['#tab-collapse-under', 19], ['#tab-preserve-at', 20],
    ['#after-accented-child', 19], ['#split-around-child', 20], ['#ordinary-under', 19], ['#ordinary-at', 20]
  ] as const
  const nativeCounts = [['#anchored-expansion-under', 19], ['#anchored-expansion', 21]] as const
  const unresolved = ['#expansion-needs-native', '#outside-inline-flow', '#locale-needs-native']
  const measured = [...sourceCounts, ...nativeCounts].map(([node]) => node)
  const result = await inspectBodyText(page, [...measured, ...unresolved])
  expect(result.measurements?.map(({ node, graphemes, source }) => ({ node, graphemes, source }))).toEqual([
    ...sourceCounts.map(([node, graphemes]) => ({ node, graphemes, source: 'source' })),
    ...nativeCounts.map(([node, graphemes]) => ({ node, graphemes, source: 'native' }))
  ])
  expect(result.findings).toEqual([
    ...['#accent-at', '#punctuation-over', '#tab-preserve-at', '#split-around-child', '#ordinary-at']
      .map(node => ({ rule: 'font-size', node, value: '12px' })),
    { rule: 'line-height', node: '#ordinary-at', value: '15px at 12px' },
    { rule: 'text-align', node: '#ordinary-at', value: 'justify' },
    { rule: 'text-transform', node: '#ordinary-at', value: 'uppercase' },
    { rule: 'font-size', node: '#anchored-expansion', value: '12px' },
    { rule: 'text-transform', node: '#anchored-expansion', value: 'uppercase' }
  ])
  expect(result.indeterminate).toEqual(unresolved.map((node, index) => ({
    node,
    reason: `${index === 2 ? '::first-line' : '::first-letter'} cutoff: child contribution cannot be isolated in native innerText`
  })))
  await expect(auditBodyText(page)).rejects.toThrow(
    /#expansion-needs-native \(::first-letter cutoff:.*#outside-inline-flow .*#locale-needs-native/u
  )
})

test('fractional font sizes pass at the minimum but a ratio of 1.4 fails', async ({ page }) => {
  await page.setContent(`<body style="font: 16px/1.5 serif">
    <p id="fractional" style="font-size: 17.6px">Fractional text at the required ratio.</p>
    <p style="font-size: 17.6px; line-height: 26.39px">A fractional ratio within the tolerance.</p>
    <p id="outside-tolerance" style="font-size: 17.6px; line-height: 26.36px">A fractional ratio outside the tolerance.</p>
    <p id="too-tight" style="font-size: 17.6px; line-height: 1.4">Fractional text with inadequate leading.</p>
  </body>`)
  const actual = await page.locator('#fractional').evaluate(el => {
    const style = getComputedStyle(el)
    return { fontSize: style.fontSize, lineHeight: style.lineHeight }
  })
  expect(actual).toEqual({ fontSize: '17.6px', lineHeight: '26.4px' })
  expect(await findingRulesAndNodes(page)).toEqual([
    { rule: 'line-height', node: '#outside-tolerance' },
    { rule: 'line-height', node: '#too-tight' }
  ])
})

test('a proved short uppercase leaf does not require native ownership for the body-text cutoff', async () => {
  const dom = new Window()
  try {
    dom.document.body.innerHTML = '<p id="label" style="text-transform: uppercase">On this passage</p>'
    const label = dom.document.getElementById('label')!
    Object.defineProperty(label, 'innerText', { value: '', configurable: true })
    const page = modeledCutoffPage(dom, '#label', '::first-letter')
    expect(await auditBodyText(page)).toEqual([])
    const measured = await inspectBodyText(page, ['#label'])
    expect(measured.indeterminate).toEqual([{ node: '#label', reason: 'native own text disagrees with original range geometry' }])

    label.textContent = 'On this passage now!'
    await expect(auditBodyText(page)).rejects.toThrow('native own text disagrees with original range geometry')
    Object.defineProperty(label, 'innerText', { value: 'ON THIS PASSAGE NOW!', configurable: true })
    expect(await findingRulesAndNodes(page)).toEqual([
      { node: '#label', rule: 'font-size' },
      { node: '#label', rule: 'text-transform' }
    ])
    label.textContent = 'ß123456789012345678'
    Object.defineProperty(label, 'innerText', { value: '', configurable: true })
    await expect(auditBodyText(page)).rejects.toThrow('native own text disagrees with original range geometry')
  } finally {
    await dom.happyDOM.close()
  }
})

test('library AI indexing guidance meets the body text minimums', async ({ page, context }) => {
  const mock = await mockApp(context, 'paper', false, { role: 'admin' })
  await page.goto('/#/library')
  await page.locator('.source-card').filter({ hasText: 'Book of Enoch' }).getByRole('button', { name: 'Details' }).click()
  const drawer = page.getByRole('dialog')
  const guidance = drawer.locator('.ai-toggle small')
  await expect(guidance).toBeVisible()
  const { size, ratio } = await guidance.evaluate(el => {
    const style = getComputedStyle(el)
    const size = parseFloat(style.fontSize)
    return { size, ratio: parseFloat(style.lineHeight) / size }
  })
  expect.soft(size, 'Library installed details .ai-toggle small font-size in px').toBeGreaterThanOrEqual(16)
  expect(ratio, 'Library installed details .ai-toggle small line-height ratio').toBeGreaterThanOrEqual(1.499)
  const toggle = drawer.getByRole('checkbox', { name: 'Allow AI and semantic indexing for everyone', exact: true })
  await expect(toggle).toHaveAccessibleDescription('Automatically eligible: repository marks this public domain.')
  await expect(toggle).toBeDisabled()
  await guidance.scrollIntoViewIfNeeded()
  const helpPoint = await guidance.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    const x = bounds.left + bounds.width / 2
    const y = bounds.top + bounds.height / 2
    return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null
  })
  if (!helpPoint) throw new Error('The disabled indexing guidance has no visible pointer target')
  await page.mouse.click(helpPoint.x, helpPoint.y)
  await expect(toggle).toBeDisabled()
  await expect(toggle).toBeChecked()
  await page.addStyleTag({ content: '.ai-toggle small { font-size: 10px !important; line-height: 1.4 !important; }' })
  expect(await auditBodyText(page)).toEqual(expect.arrayContaining([
    { rule: 'font-size', node: '#library-ai-indexing-help', value: '10px' },
    { rule: 'line-height', node: '#library-ai-indexing-help', value: '14px at 10px' }
  ]))
  mock.assertMocked()
})

const availableTranslation = 'King James Version'

async function openAvailableLibraryDetails(page: Page) {
  await page.goto('/#/library')
  await page.locator('.source-card').filter({ hasText: availableTranslation })
    .getByRole('button', { name: 'Details', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: availableTranslation, exact: true })
  await expect(drawer).toBeVisible()
  return drawer
}

async function expectNoBodyTextFindings(page: Page, scope: string) {
  const requirements = {
    'font-size': 'must be at least 16px',
    'line-height': 'must be at least 1.5 times the font size',
    'text-align': 'must avoid justify',
    'text-transform': 'must avoid uppercase'
  }
  const findings = (await auditBodyText(page)).map(({ node, rule, value }) =>
    `${node} has computed ${rule} ${value}, which ${requirements[rule as keyof typeof requirements]}`)
  expect.soft(findings, scope).toEqual([])
}

const longVersification = 'CrossWireCustomVersification'.repeat(4)
const incompleteCatalog: CatalogPayload = {
  modules: [{
    id: 'KJV', name: 'KJV', description: availableTranslation, abbreviation: 'KJV',
    type: 'Biblical Texts', language: 'en', repository: 'Fixture', version: '1.0',
    hasStrongs: false, hasGreekStrongsKeys: false, hasHebrewStrongsKeys: false,
    hasFootnotes: false, hasHeadings: false, hasRedLetterWords: false, hasCrossReferences: false,
    locked: false, installed: false, kind: 'scripture', collection: 'bible', coverage: [],
    coverageSource: 'unknown', format: 'bundled', coverageSummary: 'Unknown',
    aiEligibility: 'review-required', versification: longVersification
  }],
  diagnostics: {
    refreshedAt: 1760000000000, usedCachedCatalog: false,
    repositories: [{ name: 'Fixture', status: 'healthy', moduleCount: 1 }]
  }
}

for (const width of widths) {
  test(`Library AI indexing cancel and confirm with keyboard, help and row padding at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 })
    const mock = await mockApp(context, 'paper', false, { role: 'admin' })
    const sourceIdentity = 'fixture:installed-kjv-1'
    await page.route('http://127.0.0.1:4178/api/catalog', route => {
      if (route.request().method() !== 'GET') return route.fallback()
      const translation = incompleteCatalog.modules[0]!
      // Account initialization loads books for the installed default WEB.
      const defaultTranslation: typeof translation = {
        ...translation, id: 'WEB', name: 'WEB', abbreviation: 'WEB',
        description: 'World English Bible', aiEligibility: 'public-domain',
        coverage: ['Gen'], coverageSource: 'live', coverageSummary: 'Genesis',
        installed: true, visible: true
      }
      return route.fulfill({ json: {
        ...incompleteCatalog,
        modules: [defaultTranslation, { ...translation, installed: true, visible: true, corpusSourceIdentity: sourceIdentity }]
      } })
    })
    const requests: unknown[] = []
    await page.route('**/api/corpus/preferences', async route => {
      if (route.request().method() !== 'PUT') {
        await route.fallback()
        return
      }
      const preference = route.request().postDataJSON()
      requests.push(preference)
      await route.fulfill({ json: { preference } })
    })
    const drawer = await openAvailableLibraryDetails(page)
    const row = drawer.locator('label.ai-toggle')
    const toggle = row.getByRole('checkbox', { name: 'Allow AI and semantic indexing for everyone', exact: true })
    const help = row.locator('small')
    await expect(toggle).toBeEnabled()
    await expect(toggle).toHaveAccessibleDescription('Off until you review the license and opt in.')
    await expect(toggle).not.toBeChecked()

    const writes: string[] = []
    page.on('request', request => {
      const { pathname } = new URL(request.url())
      const method = request.method()
      if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) writes.push(`${method} ${pathname}`)
    })
    const prompts: string[] = []
    let accept = false
    page.on('dialog', async dialog => {
      prompts.push(`${dialog.type()}: ${dialog.message()}`)
      if (accept) await dialog.accept()
      else await dialog.dismiss()
    })
    const enablePrompt = expect.stringContaining('confirm: Allow KJV to be sent to the shared embedding provider?')

    for (const target of [toggle, help]) {
      await target.click()
      await expect(toggle).toBeFocused()
      await expect(toggle).not.toBeChecked()
      await expect(row.locator('input:checked')).toHaveCount(0)
    }

    // Simulate an out-of-sync DOM without changing the saved preference. Use a trusted click to reproduce native rollback.
    await toggle.evaluate((input: HTMLInputElement) => { input.checked = true })
    await expect(row.locator('input:checked')).toHaveCount(1)
    await toggle.click()
    const checkedAfterPaint = await toggle.evaluate(input => new Promise<boolean>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(input.matches(':checked'))))
    }))
    expect(checkedAfterPaint).toBe(false)
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeFocused()
    expect(prompts).toEqual([enablePrompt, enablePrompt, enablePrompt])
    expect(writes).toEqual([])

    const details = page.locator('.source-card').filter({ hasText: availableTranslation })
      .getByRole('button', { name: 'Details', exact: true })
    await page.keyboard.press('Escape')
    await expect(details).toBeFocused()
    expect(writes).toEqual([])
    await page.keyboard.press('Enter')
    await expect(toggle).not.toBeChecked()
    await page.keyboard.press('Tab')
    await expect(toggle).toBeFocused()
    expect(await toggle.evaluate(el => el.matches(':focus-visible'))).toBe(true)

    await page.keyboard.press('Space')
    await expect(toggle).toBeFocused()
    await expect(toggle).not.toBeChecked()
    await expect(row.locator('input:checked')).toHaveCount(0)
    expect(prompts).toEqual(Array(4).fill(enablePrompt))
    expect(writes).toEqual([])

    accept = true
    await page.keyboard.press('Space')
    await expect.poll(() => requests).toEqual([{ module: 'KJV', enabled: true, licenseAcknowledged: true, sourceIdentity }])
    await expect(toggle).toBeChecked()
    await expect(row.locator('input:checked')).toHaveCount(1)
    await expect(toggle).toBeFocused()
    expect(prompts).toEqual(Array(5).fill(enablePrompt))
    expect(writes).toEqual(['PUT /api/corpus/preferences'])

    await toggle.click()
    await expect.poll(() => requests).toHaveLength(2)
    await expect(toggle).not.toBeChecked()

    await row.click({ position: { x: 5, y: 5 } })
    await expect.poll(() => requests.slice(1)).toEqual([
      { module: 'KJV', enabled: false, licenseAcknowledged: false },
      { module: 'KJV', enabled: true, licenseAcknowledged: true, sourceIdentity }
    ])
    await expect(toggle).toBeChecked()
    mock.assertMocked()
  })
}

for (const width of widths) {
  test(`Library details fallback text and long values at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 })
    const mock = await mockApp(context, 'paper')
    await page.route('http://127.0.0.1:4178/api/catalog', route =>
      route.request().method() === 'GET' ? route.fulfill({ json: incompleteCatalog }) : route.fallback())
    const dialog = await openAvailableLibraryDetails(page)
    const values = dialog.locator('dd')
    const fallbackValues = [
      values.getByText('Not specified by repository', { exact: true }),
      values.getByText('This exact version has not been audited yet', { exact: true })
    ]
    const longValue = values.getByText(longVersification, { exact: true })
    for (const value of [...fallbackValues, longValue]) await expect(value).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await expectNoBodyTextFindings(page, `Library available details / paper / ${width}px / incomplete catalog`)

    const drawer = dialog.locator('.drawer')
    const { clientWidth, scrollWidth } = await drawer.evaluate(el => ({
      clientWidth: el.clientWidth, scrollWidth: el.scrollWidth
    }))
    expect.soft(scrollWidth, `Library drawer horizontal scroll width at ${width}px`).toBeLessThanOrEqual(clientWidth)
    for (const value of [...fallbackValues, longValue]) {
      const { text, fits, lineCount } = await value.evaluate(el => {
        const bounds = el.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(el)
        const lines = Array.from(range.getClientRects())
        return {
          text: el.textContent,
          fits: lines.length > 0 && lines.every(line => line.left >= bounds.left - 1 && line.right <= bounds.right + 1),
          lineCount: lines.length
        }
      })
      expect.soft(fits, `Library drawer text fits its column at ${width}px: ${text}`).toBe(true)
      if (value === longValue) expect(lineCount, 'Long metadata wraps inside the drawer').toBeGreaterThan(1)
    }
    mock.assertMocked()
  })
}

async function openReaderChapter(page: Page) {
  await page.goto('/#/read/WEB/Gen/1')
  const verse = page.locator('.verse[data-verse="1"] [data-selection-text]').getByText(
    'In the beginning, God created the heavens and the earth.', { exact: true })
  await expect(verse).toBeVisible()
  return verse
}

const cleanScreens = [
  {
    name: 'study partner',
    open: async (page: Page) => {
      await openReaderChapter(page)
      await page.getByRole('button', { name: 'Study partner', exact: true }).click()
      const partner = page.getByRole('complementary', { name: 'Study partner', exact: true })
      await expect(partner.getByText('An administrator needs to configure Study Partner.')).toBeVisible()
      await expect(partner.getByRole('status')).toHaveText('Context · Genesis 1 · WEB')
    }
  },
  {
    name: 'settings',
    open: async (page: Page) => {
      await page.goto('/#/settings')
      await expect(page.locator('form.password-form').getByText(
        'At least 12 characters; all other sessions will be signed out', { exact: true })).toBeVisible()
    }
  },
  {
    name: 'journal',
    open: async (page: Page) => {
      await page.goto('/#/journal')
      await page.getByRole('button', { name: /Creation reflection/ }).click()
      await page.getByRole('group', { name: 'Note body view' }).getByRole('button', { name: 'Preview', exact: true }).click()
      await expect(page.getByRole('region', { name: 'Note preview' })
        .getByText('A reflection on creation.', { exact: true })).toBeVisible()
    }
  },
  {
    name: 'plan',
    open: async (page: Page) => {
      await page.goto('/#/settings')
      const planToggle = page.getByRole('switch', { name: 'Bible in a year', exact: true })
      await planToggle.click()
      await expect(planToggle).toHaveAttribute('aria-checked', 'true')
      await page.goto('/#/plan')
      await expect(page.getByRole('button', { name: 'Open Genesis 1', exact: true })).toBeEnabled()
      const progress = page.locator('.progress-card .sub')
      await expect(progress).toBeVisible()
      await expect(progress).toContainText(/0 of \d+ chapters read/)
    }
  },
  {
    name: 'library available details',
    open: async (page: Page) => {
      const drawer = await openAvailableLibraryDetails(page)
      await expect(drawer.getByText('A public domain English translation.', { exact: true })).toBeVisible()
    }
  }
]

const readerFonts = [
  { id: undefined, family: 'Newsreader' },
  { id: 'atkinson', family: 'Atkinson Hyperlegible' },
  { id: 'opendyslexic', family: 'OpenDyslexic' },
  { id: 'lexend', family: 'Lexend' }
] as const

for (const theme of ['paper', 'ink'] as const) for (const width of widths) {
  test.describe(`clean app / ${theme} / ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })

    for (const { name, open } of cleanScreens) {
      test(`${name} / default reader font`, async ({ page, context }, info) => {
        const mock = await mockApp(context, theme)
        await open(page)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(page.locator('html')).not.toHaveAttribute('data-reader-font', /.+/)
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        await expectNoBodyTextFindings(page, info.titlePath.join(' / '))
        mock.assertMocked()
      })
    }

    for (const { id: readerFont, family } of readerFonts) {
      test(`reader chapter / ${readerFont ?? 'default'} reader font`, async ({ page, context }, info) => {
        const mock = await mockApp(context, theme, false, { readerFont })
        const verse = await openReaderChapter(page)
        const root = page.locator('html')
        await expect(root).toHaveAttribute('data-theme', theme)
        if (readerFont) await expect(root).toHaveAttribute('data-reader-font', readerFont)
        else await expect(root).not.toHaveAttribute('data-reader-font', /.+/)
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        await expect(verse).toHaveCSS('font-family', new RegExp(family))
        await expectNoBodyTextFindings(page, info.titlePath.join(' / '))
        mock.assertMocked()
      })
    }
  })
}

for (const { name, expected, dyslexiaFriendly } of [
  { name: 'default Read', expected: 1.85, dyslexiaFriendly: false },
  { name: 'dyslexia-friendly Read', expected: 2, dyslexiaFriendly: true }
]) {
  test(`${name} prose keeps its reading line height`, async ({ page, context }, info) => {
    const mock = await mockApp(context, 'paper', false)
    if (dyslexiaFriendly) {
      await page.goto('/#/settings')
      const preset = page.getByRole('switch', { name: 'Dyslexia-friendly', exact: true })
      await preset.press('Space')
      await expect(preset).toHaveAttribute('aria-checked', 'true')
      await expect(page.locator('#reader-line-height')).toHaveValue('2')
    }
    await page.goto('/#/read/WEB/Gen/1')
    const prose = page.locator('.verse[data-verse="1"] [data-selection-text]').getByText(
      'In the beginning, God created the heavens and the earth.', { exact: true })
    await expect(prose).toBeVisible()
    const measureProse = () => prose.evaluate(el => {
      const style = getComputedStyle(el)
      return { fontSize: style.fontSize, lineHeight: style.lineHeight, ratio: parseFloat(style.lineHeight) / parseFloat(style.fontSize) }
    })
    const original = await measureProse()
    expect(original.ratio, `${name} computed prose line-height ratio`).toBeCloseTo(expected, 3)
    await page.addStyleTag({ content: '.verses { line-height: inherit !important; }' })
    const inherited = await measureProse()
    expect(inherited.ratio).toBeCloseTo(1.5, 3)
    expect(inherited.ratio).not.toBeCloseTo(expected, 3)
    await info.attach('Computed verse line heights', { body: JSON.stringify({ original, inherited }), contentType: 'application/json' })
    mock.assertMocked()
  })
}

test('computed body and paragraph styles fail the matrix gate and cannot be baselined', async ({ page }) => {
  await page.setContent(readFileSync(new URL('./fixtures/body-text-negative.html', import.meta.url), 'utf8'))
  const findings = await findingRulesAndNodes(page)
  expect(findings).toEqual([
    { rule: 'font-size', node: 'html > body' },
    { rule: 'font-size', node: '#small' },
    { rule: 'line-height', node: '#tight' },
    { rule: 'line-height', node: '#normal' },
    { rule: 'text-align', node: '#justified' },
    { rule: 'text-transform', node: '#caps' },
    { rule: 'font-size', node: '#semantic' },
    { rule: 'line-height', node: '#chapter' },
    { rule: 'text-align', node: '#book' }
  ])
  const scope = 'fixture'
  expect(manualFailures([scope], [{ scope, findings }], []).newFailures).toHaveLength(9)
  for (const finding of findings) {
    const entry = { ...finding, scopes: [scope], reason: 'Fixture', issue: 'https://github.com/gobha-me/machaira/issues/432' }
    expect(() => manualFailures([scope], [], [entry])).toThrow(/Invalid/)
  }
})

test('body alignment, inherited capitalization and inline verse overrides are checked', async ({ page }) => {
  await page.setContent(readFileSync(new URL('./fixtures/typography-negative.html', import.meta.url), 'utf8'))
  expect(await findingRulesAndNodes(page)).toEqual([
    { rule: 'text-align', node: '#body' },
    { rule: 'font-size', node: '#small' },
    { rule: 'line-height', node: '#tight' },
    { rule: 'line-height', node: '#normal' },
    { rule: 'text-transform', node: '#caps' },
    { rule: 'font-size', node: '#reading' }
  ])
})

test('reader prose is checked even when rendered without paragraph tags', async ({ page }) => {
  await page.setContent(`<body style="font: 16px/1.5 serif">
    <span id="verse" class="verse" style="font-size: 15.9px">A short verse with enough text.</span>
    <div id="compare" class="cp-verse" style="line-height: 1.49">A comparison with enough text.</div>
    <article><div id="entry" class="text serif" style="text-align: justify">Book text with enough words.</div></article>
    <p style="font-size: 20px">Larger paragraph with proportional leading.</p>
    <p class="sr-only" style="font-size: 12px">Screen reader announcement</p>
  </body>`)
  expect(await findingRulesAndNodes(page)).toEqual([
    { rule: 'font-size', node: '#verse' },
    { rule: 'line-height', node: '#compare' },
    { rule: 'text-align', node: '#entry' }
  ])
})
