import type { Page } from '@playwright/test'
import type { ComputedFinding } from './manualChecks'

interface IndeterminateBodyText {
  node: string
  reason: string
}

type CutoffPseudo = '::first-letter' | '::first-line'

interface CutoffPseudoRead {
  origin: string
  originTransform: string
  pseudo: CutoffPseudo
  transform: string
}

interface CutoffMeasurement {
  node: string
  graphemes: number
  source: 'native' | 'source'
  ordinaryTransform: string
  pseudoReads: CutoffPseudoRead[]
}

interface BodyTextInspection {
  findings: ComputedFinding[]
  indeterminate: IndeterminateBodyText[]
  measurements?: CutoffMeasurement[]
}

export async function auditBodyText(page: Page): Promise<ComputedFinding[]> {
  const { findings, indeterminate } = await inspectBodyText(page)
  if (indeterminate.length) {
    throw new Error('Indeterminate displayed own body-text cutoff: ' +
      indeterminate.map(({ node, reason }) => `${node} (${reason})`).join(', '))
  }
  return findings
}

export function inspectBodyText(page: Page, measure: string[] = []): Promise<BodyTextInspection> {
  return page.evaluate(measure => {
    // Issue #432 defines headings and these controls as labels.
    const label = 'h1, h2, h3, h4, h5, h6, button, label, th, nav, summary, input, select, textarea, ' +
      '[role~="button"], [role~="tab"], [role~="menuitem"], [role~="option"]'
    const hidden = 'script, style, noscript, .sr-only, .visually-hidden'
    const findings: ComputedFinding[] = []
    const indeterminate: IndeterminateBodyText[] = []
    const range = document.createRange()
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    const measurements: CutoffMeasurement[] = []
    const pseudoTransforms = new WeakMap<Element, { pseudo: CutoffPseudo; transform: string }[]>()
    const blockContainer = /^(?:block(?: flow(?:-root)?)?|flow-root|list-item|table-cell|table-caption|inline-block|inline flow-root)$/u
    const latinStarter = /^(?=\p{Letter}$)[A-Za-z\u00c0-\u024f]$/u
    const rangeDisagreement = 'native own text disagrees with original range geometry'
    const whitespaceDisagreement = 'native own whitespace disagrees with original range geometry'
    const frameDisagreement = 'native own text disagrees with the original measured frame'

    type NativeFrame = { displayed: string; anchors: string[]; ownGroups: Text[][] }
    type NativeOwnership = { runs: string[] } | { reason: string } |
      { reason: string; fallback: 'nested-child' } |
      { reason: string; fallback: 'repeated-anchor'; frame: NativeFrame }

    function hasArea(rects: DOMRectList): boolean {
      return Array.from(rects).some(rect => rect.width > 0 && rect.height > 0)
    }

    function textRects(text: Text): DOMRectList {
      range.selectNodeContents(text)
      return range.getClientRects()
    }

    function hasLayoutBoundary(el: Element): boolean {
      const style = getComputedStyle(el)
      const { display } = style
      if (display === 'none') return false
      if (display === 'contents') {
        return Array.from(el.childNodes).some(node => node instanceof Element
          ? hasLayoutBoundary(node)
          : node instanceof Text && hasArea(textRects(node)))
      }
      const rects = el.getClientRects()
      if (hasArea(rects)) return true
      if (!rects.length) return false
      if (el.localName === 'br') return true
      // A block-level box interrupts the surrounding inline runs even at zero area.
      const blockLevel = /^(?:block|flow-root|flex|grid|table|list-item|-webkit-box)(?: |$)/u.test(display)
      return blockLevel && style.cssFloat === 'none' && !['absolute', 'fixed'].includes(style.position)
    }

    function displayedSource(text: Text, collapse: string): string {
      if (!textRects(text).length) return ''
      const preserveTabs = collapse === 'preserve' || collapse === 'break-spaces'
      const preserveBreaks = preserveTabs || collapse === 'preserve-breaks'
      // A Range measures the original whitespace after CSS collapse and wrapping.
      return text.data.replace(/\r\n|[\t\n\f\r\p{Zs}\u2028\u2029]/gu, (space, offset: number) => {
        if (/[\u2028\u2029]/u.test(space) || (preserveBreaks && /[\r\n]/u.test(space))) return '\n'
        range.setStart(text, offset)
        range.setEnd(text, offset + space.length)
        if (!hasArea(range.getClientRects())) return ''
        // A preserved tab breaks a grapheme before a combining mark. A space does not.
        if (space === '\t' && preserveTabs) return space
        return /^[\t\n\f\r ]+$/u.test(space) ? ' ' : space
      })
    }

    function sourceOwnRuns(el: Element, style: CSSStyleDeclaration): string[] {
      const runs = ['']
      for (const child of el.childNodes) {
        if (child instanceof Text) runs[runs.length - 1] += displayedSource(child, style.whiteSpaceCollapse)
        else if (child instanceof Element && hasLayoutBoundary(child)) runs.push('')
      }
      return runs
    }

    function countGraphemes(runs: string[], limit: number): number {
      let count = 0
      for (const run of runs) {
        // Forced breaks separate clusters without contributing a grapheme.
        for (const line of run.split(/[\r\n\u2028\u2029]/u)) {
          const clusters = segmenter.segment(line)[Symbol.iterator]()
          while (!clusters.next().done) {
            if (++count === limit) return count
          }
        }
      }
      return count
    }

    function horizontalSpaceCount(text: string): number {
      return text.match(/[\t\p{Zs}]/gu)?.length ?? 0
    }

    function transformedOwnRuns(el: Element, style: CSSStyleDeclaration): NativeOwnership {
      if (!(el instanceof HTMLElement)) return { reason: 'transformed foreign text has no native innerText' }
      if (!el.getClientRects().length) return { reason: 'element has no box for a native innerText read' }

      // A simple rendered child contributes its existing innerText in tree order.
      // Its separate read uses the same layout, language and CSS text boxes.
      const anchors: string[] = []
      const ownGroups: Text[][] = [[]]
      for (const child of el.childNodes) {
        if (child instanceof Text) {
          ownGroups[ownGroups.length - 1].push(child)
          continue
        }
        if (!(child instanceof Element)) continue
        const css = getComputedStyle(child)
        if (css.display === 'none' || child instanceof HTMLBRElement) continue
        if (!(child instanceof HTMLElement) ||
            !['inline', 'inline-block', 'block'].includes(css.display) ||
            !['static', 'relative'].includes(css.position) ||
            css.visibility !== 'visible' || css.contentVisibility === 'hidden' ||
            child.matches('input, select, textarea, option, iframe, canvas')) {
          return { reason: 'child contribution cannot be isolated in native innerText' }
        }
        if (child.childElementCount > 0) {
          return { reason: 'child contribution cannot be isolated in native innerText', fallback: 'nested-child' }
        }
        if (!child.getClientRects().length) {
          return { reason: 'child has no box for a native innerText read' }
        }
        const anchor = child.innerText
        if (!anchor || !Array.from(child.childNodes).some(node => node instanceof Text && hasArea(textRects(node)))) {
          return { reason: 'rendered child has no native text anchor' }
        }
        anchors.push(anchor)
        ownGroups.push([])
      }

      const displayed = el.innerText
      // Reject ambiguous ownership. The earliest and latest non-overlapping
      // placements must identify the same interval for every child.
      const starts: number[] = []
      let cursor = 0
      for (const anchor of anchors) {
        const start = displayed.indexOf(anchor, cursor)
        if (start < 0) return { reason: 'child text does not align with native innerText' }
        starts.push(start)
        cursor = start + anchor.length
      }
      cursor = displayed.length
      for (let i = anchors.length - 1; i >= 0; i--) {
        const anchor = anchors[i]!
        const latest = cursor < anchor.length ? -1 : displayed.lastIndexOf(anchor, cursor - anchor.length)
        if (latest !== starts[i]) {
          return {
            reason: 'child text has an ambiguous position in native innerText',
            fallback: 'repeated-anchor', frame: { displayed, anchors, ownGroups }
          }
        }
        cursor = latest
      }

      const runs: string[] = []
      cursor = 0
      for (let i = 0; i < ownGroups.length; i++) {
        const start = starts[i] ?? displayed.length
        const run = displayed.slice(cursor, start)
        const ownArea = ownGroups[i]!.some(node => hasArea(textRects(node)))
        if (ownArea !== /[^\r\n\u2028\u2029]/u.test(run)) {
          return { reason: rangeDisagreement }
        }
        if (anchors.length) {
          // Check whitespace ownership independently at the child boundaries.
          // In particular, an inline child's visible edge space belongs to the child.
          const source = ownGroups[i]!.map(text => displayedSource(text, style.whiteSpaceCollapse)).join('')
          if (horizontalSpaceCount(run) !== horizontalSpaceCount(source)) return { reason: whitespaceDisagreement }
        }
        runs.push(run)
        cursor = start + (anchors[i]?.length ?? 0)
      }
      return { runs }
    }

    function inFlow(style: CSSStyleDeclaration): boolean {
      return style.display !== 'none' && style.cssFloat === 'none' &&
        !['absolute', 'fixed'].includes(style.position) && style.contentVisibility !== 'hidden'
    }

    function simpleInlineChild(el: Element): boolean {
      const css = getComputedStyle(el)
      if (css.display === 'none') return true
      return el instanceof HTMLElement && css.display === 'inline' && inFlow(css) &&
        ['static', 'relative'].includes(css.position) && css.visibility === 'visible' &&
        !el.matches('br, wbr, img, input, select, textarea, option, iframe, canvas, audio, video, object, embed') &&
        hasArea(el.getClientRects()) && Array.from(el.children).every(simpleInlineChild)
    }

    function supportsCaseInvariantLanguage(el: Element): boolean {
      const languageOwner = el.closest('[lang], [xml\\:lang]')
      const language = languageOwner?.getAttribute('xml:lang') ?? languageOwner?.getAttribute('lang')
      // Irish uppercase can remove a hyphen. Check the resolved language too,
      // since a document can supply its language without an ancestor attribute.
      return (!language || /^en(?:-|$)/iu.test(language)) && !el.matches(':lang(ga)')
    }

    function caseInvariantOwnRuns(
      el: Element, style: CSSStyleDeclaration, pseudo: { origin: Element; transform: string }[]
    ): string[] | undefined {
      if (!(el instanceof HTMLElement) || !['block', 'inline'].includes(style.display) ||
          !inFlow(style) || !['static', 'relative'].includes(style.position) || !el.getClientRects().length ||
          !['collapse', 'preserve', 'preserve-breaks', 'break-spaces'].includes(style.whiteSpaceCollapse) ||
          ![style.textTransform, ...pseudo.map(entry => entry.transform)]
            .every(transform => ['none', 'uppercase', 'lowercase'].includes(transform)) ||
          !supportsCaseInvariantLanguage(el) || !pseudo.every(({ origin }) => supportsCaseInvariantLanguage(origin)) ||
          !Array.from(el.children).every(simpleInlineChild)) return

      // Allow the grapheme roles we can prove stable under partial casing:
      // one Latin starter stays one Latin starter, and fixed marks, ASCII
      // punctuation, digits and measured spacing keep their boundary roles.
      // Testing both maps also covers overlap between ordinary and pseudo casing.
      const fixed = /^(?:[\t\n -~]|[\u0300-\u036f])$/u
      const runs = sourceOwnRuns(el, style)
      for (const run of runs) {
        for (const character of run) {
          const upper = character.toUpperCase()
          const lower = character.toLowerCase()
          if (latinStarter.test(character)) {
            if (!latinStarter.test(upper) || !latinStarter.test(lower)) return
          } else if (!fixed.test(character) || upper !== character || lower !== character) {
            return
          }
        }
      }
      return runs
    }

    function repeatedAnchorDisagreement({ displayed, anchors, ownGroups }: NativeFrame, runs: string[]): string | undefined {
      // In the proved class each source character retains its UTF-16 length.
      // The measured runs therefore fix every child offset independently of the
      // native matches. Check native text against that complete frame.
      const totalSpaces = runs.reduce((count, run) => count + horizontalSpaceCount(run), 0)
      const anchorSpaces = anchors.reduce((count, anchor) => count + horizontalSpaceCount(anchor), 0)
      if (horizontalSpaceCount(displayed) !== totalSpaces + anchorSpaces) return whitespaceDisagreement

      let offset = 0
      for (const [index, run] of runs.entries()) {
        let ownArea = false
        for (const text of ownGroups[index]!) {
          const area = hasArea(textRects(text))
          if (!area && /[^\t\n\f\r ]/u.test(text.data)) return rangeDisagreement
          ownArea ||= area
        }
        const end = offset + run.length
        const nativeRun = displayed.slice(offset, end)
        if (ownArea !== /[^\r\n\u2028\u2029]/u.test(nativeRun)) return rangeDisagreement
        if (horizontalSpaceCount(nativeRun) !== horizontalSpaceCount(run)) return whitespaceDisagreement

        for (let i = 0; i < run.length; i++) {
          const character = run[i]!
          const native = nativeRun[i]
          if (native === character || native === character.toUpperCase() || native === character.toLowerCase()) continue
          if (/\s/u.test(character) || (native && /\s/u.test(native))) return whitespaceDisagreement
          return frameDisagreement
        }
        const anchor = anchors[index] ?? ''
        if (!displayed.startsWith(anchor, end)) return frameDisagreement
        offset = end + anchor.length
      }
      if (offset !== displayed.length) return frameDisagreement
    }

    function letterStart(text: Text): number | undefined {
      const offset = /^[\t\n\r ]*/u.exec(text.data)![0].length
      const first = text.data[offset] ?? ''
      if (latinStarter.test(first) || /^[0-9]$/u.test(first)) return offset
    }

    function hasEarlierLetter(node: Node): boolean {
      if (node instanceof Text) {
        // Measure a complete leading letter or digit, including a decomposed accent.
        const start = letterStart(node)
        if (start === undefined) return false
        const cluster = segmenter.segment(node.data).containing(start)
        if (cluster?.index !== start || !/^[\u0300-\u036f]*$/u.test(cluster.segment.slice(1))) return false
        const end = start + cluster.segment.length
        if ((node.data.codePointAt(end) ?? 0) > 127) return false
        range.setStart(node, start)
        range.setEnd(node, end)
        return hasArea(range.getClientRects())
      }
      if (!(node instanceof HTMLElement)) return false
      const css = getComputedStyle(node)
      if (!inFlow(css) || css.visibility !== 'visible' ||
          !['inline', 'contents', 'block', 'block flow', 'flow-root', 'block flow-root'].includes(css.display)) {
        return false
      }
      return Array.from(node.childNodes).some(hasEarlierLetter)
    }

    function startsAfterPseudo(origin: Element, firstOwnText: Text, pseudo: CutoffPseudo): boolean {
      if (pseudo === '::first-letter') {
        const owner = firstOwnText.parentElement!
        // A later mark or punctuation may still belong to the earlier first-letter box.
        if (letterStart(firstOwnText) === undefined || !supportsCaseInvariantLanguage(origin) ||
            !supportsCaseInvariantLanguage(owner) || origin.matches(':lang(nl)') || owner.matches(':lang(nl)')) return false
      }
      for (let node: Node = firstOwnText; node !== origin; node = node.parentNode!) {
        for (let prior = node.previousSibling; prior; prior = prior.previousSibling) {
          if (pseudo === '::first-letter') {
            if (hasEarlierLetter(prior)) return true
          } else if (prior instanceof HTMLElement) {
            const css = getComputedStyle(prior)
            if (!inFlow(css) || !prior.getClientRects().length) continue
            if (prior instanceof HTMLBRElement || (blockContainer.test(css.display) &&
                !css.display.startsWith('inline') && hasEarlierLetter(prior))) return true
          }
        }
      }
      return false
    }

    function possiblePseudoTransforms(
      el: Element, style: CSSStyleDeclaration, firstOwnText: Text, reads?: CutoffPseudoRead[]
    ) {
      const possible: { origin: Element; pseudo: CutoffPseudo; transform: string }[] = []
      for (let origin: Element | null = el; origin instanceof HTMLElement; origin = origin.parentElement) {
        const css = origin === el ? style : getComputedStyle(origin)
        if (!blockContainer.test(css.display) || !origin.getClientRects().length) continue
        let transforms = pseudoTransforms.get(origin)
        if (!transforms) {
          const block = origin
          transforms = (['::first-line', '::first-letter'] as const).map(pseudo => ({
            pseudo, transform: getComputedStyle(block, pseudo).textTransform
          }))
          pseudoTransforms.set(origin, transforms)
        }
        for (const entry of transforms) {
          reads?.push({ origin: nodePath(origin), originTransform: css.textTransform, ...entry })
          // An inherited copy of the origin's ordinary transform gives no pseudo evidence.
          if (!entry.transform || entry.transform === css.textTransform ||
              (entry.transform === 'none' && style.textTransform === 'none')) continue
          if (!startsAfterPseudo(origin, firstOwnText, entry.pseudo)) possible.push({ origin, ...entry })
        }
      }
      return possible
    }

    function nodePath(element: Element): string {
      if (element.id) return '#' + CSS.escape(element.id)
      const parent = element.parentElement
      if (!parent) return element.localName
      const siblings = Array.from(parent.children).filter(e => e.localName === element.localName)
      const className = element.classList.item(0)
      const segment = element.localName + (className ? '.' + CSS.escape(className) : '')
        + (siblings.length > 1 ? ':nth-of-type(' + (siblings.indexOf(element) + 1) + ')' : '')
      return nodePath(parent) + ' > ' + segment
    }

    const elements = [document.body, ...document.body.querySelectorAll('*')]
    for (const el of elements) {
      const directText = Array.from(el.childNodes).filter(node => node instanceof Text)
      if (!directText.some(node => node.length)) continue
      const labelAncestor = el.closest(label)
      const libraryHelp = el.matches('label.ai-toggle > span > small#library-ai-indexing-help')
      if ((labelAncestor && !libraryHelp) || el.closest(hidden)) continue

      const style = getComputedStyle(el)
      if (style.visibility !== 'visible') continue
      let concealed = false
      for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
        const ancestorStyle = ancestor === el ? style : getComputedStyle(ancestor)
        if (ancestorStyle.opacity === '0' || ancestorStyle.contentVisibility === 'hidden') {
          concealed = true
          break
        }
      }
      if (concealed) continue
      const measuredText = directText.filter(node => hasArea(textRects(node)))
      if (!measuredText.length) continue

      const size = parseFloat(style.fontSize)
      const ratio = parseFloat(style.lineHeight) / size
      const failingSize = size < 16
      // "normal" parses to NaN and gives no guaranteed minimum.
      const failingLeading = !(ratio >= 1.5 - 0.001)
      const justified = style.textAlign === 'justify'
      const uppercase = style.textTransform.includes('uppercase')
      // An unknown length cannot affect the result when every style meets the rule.
      if (!failingSize && !failingLeading && !justified && !uppercase) continue

      const pseudoReads: CutoffPseudoRead[] | undefined = measure.length && measure.includes(nodePath(el)) ? [] : undefined
      const firstOwnText = measuredText.find(node => /\S/u.test(node.data)) ?? measuredText[0]!
      const pseudo = possiblePseudoTransforms(el, style, firstOwnText, pseudoReads)
      const sourceLength = directText.reduce((sum, node) => sum + node.length, 0)
      const needsCasing = style.textTransform !== 'none' || pseudo.length > 0
      if (!needsCasing && !pseudoReads && sourceLength < 20) continue
      if (!pseudoReads && style.textTransform !== 'none' && !el.childElementCount) {
        // A proved short leaf cannot produce a body-text finding, even when its
        // ordinary native text read disagrees with its original Range.
        const runs = caseInvariantOwnRuns(el, style, pseudo)
        if (runs && countGraphemes(runs, 20) < 20) continue
      }

      const node = nodePath(el)
      let source = !needsCasing ? sourceOwnRuns(el, style) : undefined
      // A leaf with only possible pseudo casing needs no native read if the count is invariant.
      if (needsCasing && style.textTransform === 'none' && !el.childElementCount) {
        source = caseInvariantOwnRuns(el, style, pseudo)
      }
      let result = source ? { runs: source } : transformedOwnRuns(el, style)
      if ('fallback' in result) {
        if (result.fallback === 'nested-child') {
          source = caseInvariantOwnRuns(el, style, pseudo)
          if (source) result = { runs: source }
        } else if (result.fallback === 'repeated-anchor' && style.textTransform === 'none') {
          const runs = caseInvariantOwnRuns(el, style, pseudo)
          if (runs) {
            const reason = repeatedAnchorDisagreement(result.frame, runs)
            if (reason) result = { reason }
            else {
              source = runs
              result = { runs }
            }
          }
        }
      }
      if ('reason' in result) {
        const cutoffs = Array.from(new Set(pseudo.map(({ pseudo }) => pseudo))).join(' and ')
        const reason = cutoffs ? `${cutoffs} cutoff: ${result.reason}` : result.reason
        indeterminate.push({ node, reason })
        continue
      }
      const graphemes = countGraphemes(result.runs, pseudoReads ? Infinity : 20)
      if (pseudoReads) measurements.push({
        node, graphemes, source: source ? 'source' : 'native', ordinaryTransform: style.textTransform, pseudoReads
      })
      if (graphemes < 20) continue

      if (failingSize) findings.push({ rule: 'font-size', node, value: style.fontSize })
      if (failingLeading) findings.push({ rule: 'line-height', node, value: `${style.lineHeight} at ${style.fontSize}` })
      if (justified) findings.push({ rule: 'text-align', node, value: style.textAlign })
      if (uppercase) findings.push({ rule: 'text-transform', node, value: style.textTransform })
    }
    return { findings, indeterminate, ...(measure.length ? { measurements } : {}) }
  }, measure)
}
