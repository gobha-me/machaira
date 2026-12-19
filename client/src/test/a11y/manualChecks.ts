import type { Page } from '@playwright/test'

export interface ManualFinding { rule: string; node: string }
export interface ComputedFinding extends ManualFinding { value: string }
export interface ManualObservation { scope: string; findings: ManualFinding[] }
export interface ManualBaseline extends ManualFinding { scopes: string[]; reason: string; issue: string }

const baselineRules = ['focus-obscured', 'focus-indicator', 'text-clipped', 'text-overlap']
export function validateManualBaseline(expected: string[], baseline: ManualBaseline[]) {
  const seen = new Set<string>()
  for (const entry of baseline) {
    if (!baselineRules.includes(entry.rule) || !entry.node?.trim() || !entry.reason?.trim() ||
        !/^https:\/\/github\.com\/gobha-me\/machaira\/issues\/\d+$/.test(entry.issue) ||
        !Array.isArray(entry.scopes) || !entry.scopes.length) throw new Error('Invalid manual baseline entry: ' + JSON.stringify(entry))
    for (const scope of entry.scopes) {
      const key = JSON.stringify([scope, entry.rule, entry.node])
      if (!expected.includes(scope) || seen.has(key)) throw new Error('Invalid or duplicate manual baseline scope: ' + key)
      seen.add(key)
    }
  }
}

export function manualFailures(expected: string[], observations: ManualObservation[], baseline: ManualBaseline[]) {
  const key = (scope: string, finding: ManualFinding) => JSON.stringify([scope, finding.rule, finding.node])
  validateManualBaseline(expected, baseline)
  const rows = baseline.flatMap(({ scopes, ...entry }) => scopes.map(scope => ({ ...entry, scope })))
  const allowed = new Set(rows.map(entry => key(entry.scope, entry)))
  const observed = new Set(observations.flatMap(({ scope, findings }) => findings.map(f => key(scope, f))))
  const missing = expected.filter(scope => !observations.some(o => o.scope === scope))
  return {
    missing,
    stale: missing.length ? null : rows.filter(entry => !observed.has(key(entry.scope, entry))),
    newFailures: observations.flatMap(({ scope, findings }) =>
      findings.filter(f => !allowed.has(key(scope, f)) || findings.filter(other => key(scope, other) === key(scope, f)).length > 1).map(f => ({ scope, ...f })))
  }
}

// This function runs entirely in the browser. Use structural selectors instead
// of text so changing labels does not accidentally waive a different control.
function browserChecks(check: 'focus' | 'spacing' | 'bodyText' | 'motion' | 'reflow') {
  function nodePath(element: Element): string {
    if (element.id) return '#' + CSS.escape(element.id)
    const parent = element.parentElement
    if (!parent) return element.localName
    const siblings = Array.from(parent.children).filter(e => e.localName === element.localName)
    const segment = element.localName + (siblings.length > 1 ? ':nth-of-type(' + (siblings.indexOf(element) + 1) + ')' : '')
    return nodePath(parent) + ' > ' + segment
  }
  function visible(el: Element) {
    const style = getComputedStyle(el)
    return style.visibility === 'visible' && style.display !== 'none' && el.getClientRects().length > 0
  }
  function indicator(el: Element) {
    const s = getComputedStyle(el)
    return {
      outline: [s.outlineStyle, s.outlineWidth, s.outlineColor, s.outlineOffset].join(' '),
      shadow: s.boxShadow,
      visibleShadow: s.boxShadow !== 'none' && !/^rgba\(0, 0, 0, 0\)/.test(s.boxShadow),
      visibleOutline: s.outlineStyle !== 'none' && s.outlineStyle !== 'hidden' && parseFloat(s.outlineWidth) > 0 && s.outlineColor !== 'rgba(0, 0, 0, 0)'
    }
  }
  function uncovered(el: Element) {
    const rect = el.getBoundingClientRect()
    // Scrolling into view may not make an oversized control fully visible.
    // Use the centre of the visible portion, but do not subtract sticky
    // overlays: elementFromPoint must detect those.
    let left = Math.max(rect.left, 0), right = Math.min(rect.right, innerWidth)
    let top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight)
    const centerX = (rect.left + rect.right) / 2, centerY = (rect.top + rect.bottom) / 2
    let scrollXReachable = false, scrollYReachable = false
    for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const s = getComputedStyle(ancestor)
      const r = ancestor.getBoundingClientRect()
      if (/auto|scroll/.test(s.overflowX)) scrollXReachable = true
      if (/auto|scroll/.test(s.overflowY)) scrollYReachable = true
      if (/auto|scroll|hidden|clip/.test(s.overflowX)) {
        left = Math.max(left, r.left + ancestor.clientLeft)
        right = Math.min(right, r.left + ancestor.clientLeft + ancestor.clientWidth)
        if (!scrollXReachable && /hidden|clip/.test(s.overflowX) && (centerX < left || centerX >= right)) return false
      }
      if (/auto|scroll|hidden|clip/.test(s.overflowY)) {
        top = Math.max(top, r.top + ancestor.clientTop)
        bottom = Math.min(bottom, r.top + ancestor.clientTop + ancestor.clientHeight)
        if (!scrollYReachable && /hidden|clip/.test(s.overflowY) && (centerY < top || centerY >= bottom)) return false
      }
    }
    if (right <= left || bottom <= top) return false
    const hit = document.elementFromPoint(
      centerX >= left && centerX < right ? centerX : (left + right) / 2,
      centerY >= top && centerY < bottom ? centerY : (top + bottom) / 2)
    return !!hit && (hit === el || el.contains(hit))
  }
  const focusables = check !== 'focus' ? [] : Array.from(document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]'))
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && visible(el))
  const original = document.activeElement as HTMLElement | null
  const initial = new Map(focusables.filter(el => el !== original).map(el => [el, indicator(el)]))
  const scroll = check !== 'focus' ? [] : [{ el: document.scrollingElement, x: scrollX, y: scrollY }, ...Array.from(document.querySelectorAll<HTMLElement>('*'))
    .filter(el => el.scrollTop || el.scrollLeft || el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
    .map(el => ({ el, x: el.scrollLeft, y: el.scrollTop }))]
  const visited = new Set<Element>()
  const findings: ManualFinding[] = []
  let previous: { el: Element; node: string; focused: ReturnType<typeof indicator> } | undefined
  function step() {
    const active = document.activeElement
    if (previous && previous.el !== active) {
      const before = previous.el.isConnected ? indicator(previous.el) : initial.get(previous.el as HTMLElement)
      if (!before || (!previous.focused.visibleOutline && !previous.focused.visibleShadow)
        || (previous.focused.outline === before.outline && previous.focused.shadow === before.shadow)) {
        findings.push({ rule: 'focus-indicator', node: previous.node })
      }
      previous = undefined
    }
    if (!active || active === document.body || active === document.documentElement) return false
    if (visited.has(active)) {
      // Single-stop focus traps never blur on Tab. Compare against the
      // unfocused snapshot, or briefly blur the sole stop to measure it.
      if (previous) {
        const stop = previous.el as HTMLElement
        let before = initial.get(stop)
        if (!before) {
          stop.blur()
          before = indicator(stop)
          stop.focus({ preventScroll: true })
        }
        if ((!previous.focused.visibleOutline && !previous.focused.visibleShadow) ||
          (before.outline === previous.focused.outline && before.shadow === previous.focused.shadow)) {
          findings.push({ rule: 'focus-indicator', node: previous.node })
        }
      }
      return true
    }
    visited.add(active)
    const node = nodePath(active)
    if (!uncovered(active)) findings.push({ rule: 'focus-obscured', node })
    previous = { el: active, node, focused: indicator(active) }
    return false
  }
  function finish() {
    if (original?.isConnected && original !== document.body) original.focus({ preventScroll: true })
    else (document.activeElement as HTMLElement | null)?.blur()
    for (const { el, x, y } of scroll) el?.scrollTo(x, y)
    return findings
  }

  function bodyText() {
    const found: ManualFinding[] = []
    // Include reading, search and note prose outside paragraphs. Short
    // labels marked up as paragraphs still have to meet the same limits.
    const selectors = [
      'body', 'p', '[role="paragraph"]', '.verses', '.verse', '[data-selection-text]',
      'article.entry > .text', '.text.serif', '.context.serif', '.rtext',
      '.rtext-note', '.preview.serif', '.body-input', '.xref-text', '.cp-verse', '.cc-text'
    ]
    for (const el of document.querySelectorAll(selectors.join(','))) {
      if (!visible(el) || el.closest('.sr-only, .visually-hidden')) continue
      const style = getComputedStyle(el)
      const size = parseFloat(style.fontSize)
      const node = nodePath(el)
      if (size < 16) found.push({ rule: 'font-size', node })
      // "normal" has no guaranteed minimum and parses to NaN.
      if (!(parseFloat(style.lineHeight) >= 1.5 * size)) found.push({ rule: 'line-height', node })
      if (style.textAlign === 'justify') found.push({ rule: 'text-align', node })
      if (style.textTransform.includes('uppercase')) found.push({ rule: 'text-transform', node })
    }
    return found
  }

  function spacing() {
    const style = document.createElement('style')
    style.textContent = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }'
    document.head.append(style)
    try {
      const found = new Map<string, ManualFinding>()
      const add = (rule: string, node: string) => found.set(rule + ':' + node, { rule, node })
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      const boxes: { el: Element; node: string; rect: DOMRect; clipped: DOMRect; layer: Element | null; scroller: Element | null }[] = []
      // An opaque overlay intentionally occludes background content. Compare
      // text within its own paint layer, while the focus audit separately
      // checks whether the keyboard can reach the obscured background.
      function layer(el: Element) {
        for (let a: Element | null = el; a; a = a.parentElement) {
          const s = getComputedStyle(a)
          if (a.matches('[role="dialog"], [popover]') ||
              (a.id && document.querySelector('[aria-controls="' + CSS.escape(a.id) + '"][aria-expanded="true"]')) ||
              (s.position === 'absolute' && a.matches('[role="toolbar"]')) ||
              (/fixed|sticky/.test(s.position) && s.zIndex !== 'auto' &&
              s.backgroundColor !== 'rgba(0, 0, 0, 0)')) return a
        }
        return null
      }
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const el = text.parentElement
        if (!el || !text.textContent?.trim() || !visible(el) || el.closest('script, style, noscript, svg')) continue
        // Visually hidden accessible labels are intentionally clipped rather
        // than displayed. Do not confuse them with visible body text.
        if (el.closest('.sr-only, .visually-hidden')) continue
        const range = document.createRange()
        range.selectNodeContents(text)
        const node = nodePath(el)
        const own = getComputedStyle(el)
        if ((/hidden|clip/.test(own.overflowX) && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) ||
            (/hidden|clip/.test(own.overflowY) && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1)) {
          add('text-clipped', node)
        }
        for (const rect of Array.from(range.getClientRects())) {
          if (!rect.width || !rect.height) continue
          let scrollXReachable = false, scrollYReachable = false
          let scroller: Element | null = null
          let left = rect.left, right = rect.right, top = rect.top, bottom = rect.bottom
          for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
            const s = getComputedStyle(ancestor)
            if (/auto|scroll/.test(s.overflowX)) scrollXReachable = true
            if (/auto|scroll/.test(s.overflowY)) scrollYReachable = true
            if (!scroller && /auto|scroll/.test(s.overflowX + ' ' + s.overflowY)) scroller = ancestor
            const r = ancestor.getBoundingClientRect()
            if (/auto|scroll|hidden|clip/.test(s.overflowX)) {
              left = Math.max(left, r.left + ancestor.clientLeft)
              right = Math.min(right, r.left + ancestor.clientLeft + ancestor.clientWidth)
            }
            if (/auto|scroll|hidden|clip/.test(s.overflowY)) {
              top = Math.max(top, r.top + ancestor.clientTop)
              bottom = Math.min(bottom, r.top + ancestor.clientTop + ancestor.clientHeight)
            }
            if (!/hidden|clip/.test(s.overflowX + ' ' + s.overflowY)) continue
            if ((!scrollXReachable && /hidden|clip/.test(s.overflowX) && (rect.left < r.left + ancestor.clientLeft - 1 || rect.right > r.left + ancestor.clientLeft + ancestor.clientWidth + 1)) ||
                (!scrollYReachable && /hidden|clip/.test(s.overflowY) && (rect.top < r.top + ancestor.clientTop - 1 || rect.bottom > r.top + ancestor.clientTop + ancestor.clientHeight + 1))) {
              add('text-clipped', node)
            }
          }
          boxes.push({ el, node, rect, clipped: new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top)), layer: layer(el), scroller })
        }
      }
      // Sort by top to avoid comparing all pairs on long scrollable screens.
      boxes.sort((a, b) => a.rect.top - b.rect.top)
      for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i]!
        for (let j = i + 1; j < boxes.length; j++) {
          const b = boxes[j]!
          if (b.rect.top >= a.rect.bottom - 1) break
          if (a.el === b.el || a.layer !== b.layer) continue
          // Content in one scrollport may geometrically extend behind another
          // region, but it's only painted within that scrollport. Still test
          // offscreen text against other text in the same scrollport.
          const ar = a.scroller === b.scroller ? a.rect : a.clipped
          const br = a.scroller === b.scroller ? b.rect : b.clipped
          if (Math.min(ar.right, br.right) - Math.max(ar.left, br.left) > 1 &&
              Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top) > 1) {
            add('text-overlap', [a.node, b.node].sort().join(' + '))
          }
        }
      }
      return [...found.values()]
    } finally {
      style.remove()
    }
  }
  function motion(): ComputedFinding[] {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) throw new Error('Reduced motion is required')
    const briefFadeMs = 200
    const found: ComputedFinding[] = []
    const times = (list: string) => list.split(',').map(value => {
      const time = value.trim()
      return parseFloat(time) * (time.endsWith('ms') ? 1 : 1000)
    })
    const fadeProperties = new Set([
      'opacity', 'fill-opacity', 'stroke-opacity', 'stop-opacity', 'flood-opacity', 'color',
      'background-color', 'border-color', 'border-block-color', 'border-inline-color', 'border-top-color', 'border-right-color',
      'border-bottom-color', 'border-left-color', 'border-block-start-color', 'border-block-end-color',
      'border-inline-start-color', 'border-inline-end-color', 'outline-color', 'text-decoration-color',
      'text-emphasis-color', 'column-rule-color', 'caret-color', 'accent-color', 'fill', 'stroke',
      'flood-color', 'lighting-color', 'stop-color'
    ])
    const metadata = ['offset', 'computedOffset', 'easing', 'composite']
    const inspected = new WeakMap<Element, Set<string>>()
    function describeKeyframes(effect: KeyframeEffect) {
      const frames = effect.getKeyframes()
      const properties = [...new Set(frames.flatMap(frame =>
        Object.keys(frame).filter(key => !metadata.includes(key))
          .map(key => key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()))))]
      // SVG paint properties also accept non-colour values such as paint servers.
      const isFade = properties.every(key => fadeProperties.has(key)) && frames.every(frame =>
        [frame.fill, frame.stroke].every(paint => paint === undefined ||
          (typeof paint === 'string' && CSS.supports('color', paint))))
      return { properties, isFade }
    }
    const namedKeyframes = new Map<string, { name: string; properties: string[]; isFade: boolean }>()
    function resolveKeyframes(name: string) {
      const cached = namedKeyframes.get(name)
      if (cached) return cached

      // Ask the browser to resolve the named keyframes against the active stylesheets.
      // The paused probe leaves the hidden element or ungenerated pseudo-element alone.
      const probe = document.createElement('div')
      probe.style.cssText = 'all: initial !important; position: fixed !important; visibility: hidden !important; ' +
        'animation-duration: 1ms !important; animation-play-state: paused !important; animation-fill-mode: both !important'
      probe.style.setProperty('animation-name', name, 'important')
      document.body.append(probe)
      try {
        const animation = probe.getAnimations().find(animation => animation instanceof CSSAnimation)
        const result = {
          name: animation?.animationName ?? name,
          ...(animation?.effect instanceof KeyframeEffect
            ? describeKeyframes(animation.effect)
            : { properties: [], isFade: true })
        }
        namedKeyframes.set(name, result)
        return result
      } finally {
        probe.remove()
      }
    }
    // Keep completed CSS animations available for inspecting their keyframes
    // even if the state took longer to become ready than the animation lasted.
    const retain = document.createElement('style')
    retain.textContent = '*, *::before, *::after { animation-fill-mode: both !important }'
    document.head.append(retain)
    try {
      for (const animation of document.getAnimations()) {
        const effect = animation.effect
        if (!(effect instanceof KeyframeEffect) || !effect.target || animation instanceof CSSTransition) continue
        const pseudo = effect.pseudoElement ?? ''
        if (animation instanceof CSSAnimation) {
          const names = inspected.get(effect.target) ?? new Set<string>()
          names.add(pseudo + ':' + CSS.escape(animation.animationName))
          inspected.set(effect.target, names)
        }
        const timing = effect.getComputedTiming()
        const delay = timing.delay ?? 0
        const endDelay = timing.endDelay ?? 0
        const active = typeof timing.activeDuration === 'number' ? timing.activeDuration : Infinity
        if (!active && delay <= 0 && endDelay <= 0 && timing.iterations !== Infinity) continue
        const { properties, isFade } = describeKeyframes(effect)
        const elapsed = active + Math.max(0, delay) + Math.max(0, endDelay)
        if (elapsed > briefFadeMs || timing.iterations !== 1 || !isFade) {
          const name = animation instanceof CSSAnimation ? animation.animationName : 'Web animation'
          const repeats = timing.iterations === Infinity ? 'infinite' : timing.iterations
          found.push({
            rule: 'animation', node: nodePath(effect.target) + pseudo,
            value: `${name} [${properties.join(', ')}], duration ${String(timing.duration)}ms, delay ${delay}ms, end delay ${endDelay}ms, iterations ${repeats}`
          })
        }
      }
      for (const element of document.querySelectorAll('*')) {
        for (const pseudo of ['', '::before', '::after']) {
          const css = getComputedStyle(element, pseudo)
          if (css.scrollBehavior === 'smooth') {
            found.push({ rule: 'scroll-behavior', node: nodePath(element) + pseudo, value: css.scrollBehavior })
          }
          // Hidden elements and pseudo-elements without a generated box can
          // still have named animations in their computed style.
          if (css.animationName !== 'none') {
            const durations = times(css.animationDuration)
            const delays = times(css.animationDelay)
            const repeats = css.animationIterationCount.split(',').map(value => value.trim())
            // A computed name may contain an escaped comma or whitespace.
            // Keep each CSS token intact so the probe can parse it as written.
            const names = css.animationName.match(/"(?:\\.|[^"\\])*"|(?:\\(?:[0-9a-f]{1,6}[ \t\n\f\r]?|.)|[^, \t\n\f\r\\"])+/gi) ?? []
            const liveNames = inspected.get(element)
            for (const [index, token] of names.entries()) {
              if (token === 'none' || liveNames?.has(pseudo + ':' + token)) continue
              const duration = durations[index % durations.length]!
              const delay = delays[index % delays.length]!
              const iterations = repeats[index % repeats.length]!
              const active = duration * Number(iterations)
              if (!active && delay <= 0 && iterations !== 'infinite') continue
              const { name, properties, isFade } = resolveKeyframes(token)
              if (liveNames?.has(pseudo + ':' + CSS.escape(name))) continue
              if (iterations === 'infinite' || active + Math.max(delay, 0) > briefFadeMs ||
                  (active > 0 && iterations !== '1') || !isFade) {
                found.push({
                  rule: 'animation', node: nodePath(element) + pseudo,
                  value: `${name} [${properties.join(', ')}], duration ${duration}ms, delay ${delay}ms, iterations ${iterations}`
                })
              }
            }
          }
          if (css.transitionProperty === 'none' || (css.transitionDuration === '0s' && css.transitionDelay === '0s')) continue
          // Transitions may be idle. CSS repeats shorter duration and delay
          // lists to match the computed property list.
          const durations = times(css.transitionDuration)
          const delays = times(css.transitionDelay)
          for (const [index, property] of css.transitionProperty.split(',').map(value => value.trim()).entries()) {
            const duration = durations[index % durations.length]!
            const delay = delays[index % delays.length]!
            if (property === 'none' || (!duration && delay <= 0)) continue
            if (!fadeProperties.has(property) || duration + Math.max(0, delay) > briefFadeMs) {
              found.push({
                rule: 'transition', node: nodePath(element) + pseudo,
                value: `${property}, duration ${duration}ms, delay ${delay}ms`
              })
            }
          }
        }
      }
      return found
    } finally {
      retain.remove()
    }
  }

  function reflow(): ComputedFinding[] {
    const root = document.documentElement
    const scroller = document.scrollingElement ?? root
    const tolerance = 1 // scroll and client dimensions are rounded to integer CSS pixels
    const found: ComputedFinding[] = []
    const overX = scroller.scrollWidth > root.clientWidth + tolerance
    const overY = scroller.scrollHeight > root.clientHeight + tolerance
    if (overX) {
      found.push({
        rule: overY ? 'two-axis-scroll' : 'horizontal-scroll', node: nodePath(scroller),
        value: overY
          ? `${scroller.scrollWidth}×${scroller.scrollHeight}px content in ${root.clientWidth}×${root.clientHeight}px viewport`
          : `${scroller.scrollWidth}px content in ${root.clientWidth}px viewport`
      })
    }
    const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll'
    const clips = (overflow: string) => overflow === 'hidden' || overflow === 'clip'
    const ports = new Map<Element, {
      overflowX: string; overflowY: string; reportedX: boolean; reportedY: boolean; canvas: Element | null
      reverseX: boolean; reverseY: boolean
    }>()
    function outsideScrollRange(start: number, end: number, size: number, extent: number, offset: number, reverse: boolean) {
      // Translate back to offset zero, then include all edges exposed by scrolling.
      const travel = Math.max(0, extent - size)
      const min = reverse ? -travel : 0
      const max = reverse ? size : size + travel
      return start + offset < min - tolerance || end + offset > max + tolerance
    }
    function scrollDirections(css: CSSStyleDeclaration) {
      const horizontalWriting = css.writingMode === 'horizontal-tb'
      const flex = css.display === 'flex' || css.display === 'inline-flex'
      const inlineStartsAtEnd = (css.direction === 'rtl') !== (css.writingMode === 'sideways-lr')
      const reverseInline = inlineStartsAtEnd !== (flex && css.flexDirection === 'row-reverse')
      const reverseBlock = css.writingMode.endsWith('-rl') !== (flex && css.flexDirection === 'column-reverse')
      return {
        reverseX: horizontalWriting ? reverseInline : reverseBlock,
        reverseY: horizontalWriting ? reverseBlock : reverseInline
      }
    }
    const rootDirections = scrollDirections(getComputedStyle(scroller))
    function clippingParent(element: Element) {
      const position = getComputedStyle(element).position
      // A positioned box can escape intervening clipping ancestors when
      // its containing block is further up the tree (or is the viewport).
      if (element instanceof HTMLElement && (position === 'absolute' || position === 'fixed')) {
        return element.offsetParent
      }
      return element.parentElement
    }
    function checkClipping(element: Element, rect: DOMRect, position: string, kind: 'box' | 'text' = 'box') {
      let checkX = true, checkY = true
      const isBox = kind === 'box'
      const parent = isBox ? clippingParent(element) : element
      const documentParent = parent === document.body || parent === root
      let reachesDocument = documentParent
      for (let ancestor = parent; ancestor && (checkX || checkY); ancestor = clippingParent(ancestor)) {
        if (ancestor === document.body || ancestor === root) reachesDocument = true
        const port = ports.get(ancestor)
        if (!port) continue
        const { overflowX, overflowY, reportedX, reportedY, canvas, reverseX, reverseY } = port
        const clipX = clips(overflowX), clipY = clips(overflowY)
        const scrollX = scrolls(overflowX), scrollY = scrolls(overflowY)
        if (element !== canvas && (isBox || scrollX || scrollY)) {
          const box = ancestor.getBoundingClientRect()
          const x = box.left + ancestor.clientLeft
          const y = box.top + ancestor.clientTop
          const { clientWidth, clientHeight } = ancestor
          const pastX = rect.left < x - tolerance || rect.right > x + clientWidth + tolerance
          const pastY = rect.top < y - tolerance || rect.bottom > y + clientHeight + tolerance
          const unreachableX = checkX && scrollX && pastX &&
            outsideScrollRange(rect.left - x, rect.right - x, clientWidth, ancestor.scrollWidth, ancestor.scrollLeft, reverseX)
          const unreachableY = checkY && scrollY && pastY &&
            outsideScrollRange(rect.top - y, rect.bottom - y, clientHeight, ancestor.scrollHeight, ancestor.scrollTop, reverseY)
          const clipped = unreachableX || unreachableY || (isBox &&
            ((checkX && clipX && !reportedX && pastX) || (checkY && clipY && !reportedY && pastY)))
          const horizontal = isBox && canvas && checkX && scrollX && pastX
          if (clipped || horizontal) {
            found.push({
              rule: clipped ? 'content-clipped' : checkY && scrollY && pastY ? 'two-axis-scroll' : 'horizontal-scroll',
              node: nodePath(element),
              value: `${kind} (${rect.left - x}, ${rect.top - y})–(${rect.right - x}, ${rect.bottom - y}) in ${clientWidth}×${clientHeight}px ${nodePath(ancestor)} (${overflowX} / ${overflowY})`
            })
            if (!isBox) return true
          }
        }
        // Outer ports see the inner scrollport's box. Its contents can scroll
        // within that box or are already clipped by it.
        checkX = checkX && !clipX && !scrollX
        checkY = checkY && !clipY && !scrollY
      }
      // Relative boxes can reach the document through ordinary wrappers.
      // Check the viewport only on axes still exposed after ancestor clipping.
      if (isBox && (checkX || checkY) &&
          ((position === 'relative' && reachesDocument) || (position === 'absolute' && documentParent))) {
        const { clientWidth, clientHeight } = root
        const unreachableX = checkX && outsideScrollRange(
          rect.left, rect.right, clientWidth, scroller.scrollWidth, scroller.scrollLeft, rootDirections.reverseX)
        const unreachableY = checkY && outsideScrollRange(
          rect.top, rect.bottom, clientHeight, scroller.scrollHeight, scroller.scrollTop, rootDirections.reverseY)
        if (unreachableX || unreachableY) {
          found.push({
            rule: 'content-clipped', node: nodePath(element),
            value: 'box (' + rect.left + ', ' + rect.top + ')–(' + rect.right + ', ' + rect.bottom +
              ') outside reachable area of ' + clientWidth + '×' + clientHeight + 'px document viewport'
          })
        }
      }
      return false
    }
    let textRange: Range | undefined
    function checkIndentedText(element: HTMLElement, position: string) {
      // An indent can move painted text outside its box without adding scroll
      // travel. Use each line fragment so ordinary wrapping stays reachable.
      for (const child of element.childNodes) {
        if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue
        textRange ??= document.createRange()
        textRange.selectNodeContents(child)
        for (const fragment of textRange.getClientRects()) {
          if (fragment.width > 0 && fragment.height > 0 && checkClipping(element, fragment, position, 'text')) return
        }
      }
    }
    for (const element of document.querySelectorAll('body, body *')) {
      if (element === scroller || !visible(element)) continue
      const css = getComputedStyle(element)
      // A one-pixel accessible label with an empty paint area has no
      // visible content to reflow. Ordinary clipping is still a finding.
      if (css.position === 'absolute' && element.clientWidth <= 1 && element.clientHeight <= 1 &&
          (css.clipPath === 'inset(50%)' || css.clip === 'rect(0px, 0px, 0px, 0px)')) continue
      const x = element.clientWidth > 0 && element.scrollWidth > element.clientWidth + tolerance
      const y = element.clientHeight > 0 && element.scrollHeight > element.clientHeight + tolerance
      const canvas = element.matches('.map-viewport') ? element.querySelector(':scope > canvas') : null
      // The map's scroll dimensions include its pannable canvas. Check its
      // other contents by geometry, without attributing canvas overflow to them.
      const reportedX = !canvas && x && clips(css.overflowX)
      const reportedY = !canvas && y && clips(css.overflowY)
      const clipped = reportedX || reportedY
      const horizontal = !canvas && x && scrolls(css.overflowX)
      if (clips(css.overflowX) || clips(css.overflowY) || scrolls(css.overflowX) || scrolls(css.overflowY)) {
        ports.set(element, {
          overflowX: css.overflowX, overflowY: css.overflowY, reportedX, reportedY, canvas,
          ...scrollDirections(css)
        })
      }
      const rect = element.getBoundingClientRect()
      checkClipping(element, rect, css.position)
      if (ports.size && element instanceof HTMLElement && css.textIndent !== '0px') {
        checkIndentedText(element, css.position)
      }
      if (clipped || horizontal) {
        found.push({
          rule: clipped ? 'content-clipped' : y && scrolls(css.overflowY) ? 'two-axis-scroll' : 'horizontal-scroll',
          node: nodePath(element),
          value: `${element.scrollWidth}×${element.scrollHeight}px content in ${element.clientWidth}×${element.clientHeight}px (${css.overflowX} / ${css.overflowY})`
        })
      }
      if (css.position === 'fixed') {
        if (rect.left < -tolerance || rect.right > root.clientWidth + tolerance ||
            rect.top < -tolerance || rect.bottom > root.clientHeight + tolerance) {
          found.push({ rule: 'viewport-clipped', node: nodePath(element),
            value: `fixed box (${rect.left}, ${rect.top})–(${rect.right}, ${rect.bottom}) in ${root.clientWidth}×${root.clientHeight}px viewport` })
        }
      }
    }
    return found
  }

  return { step, finish, bodyText, spacing, motion, reflow, limit: focusables.length ? focusables.length * 2 + 10 : 0 }
}

export async function auditFocus(page: Page): Promise<ManualFinding[]> {
  const state = await page.evaluateHandle(browserChecks, 'focus' as const)
  try {
    const limit = await state.evaluate(s => s.limit)
    if (!limit) return []
    for (let n = 0; n < limit; n++) {
      await page.keyboard.press('Tab')
      if (await state.evaluate(s => s.step())) return await state.evaluate(s => s.finish())
    }
    throw new Error('Keyboard focus did not complete a traversal within the tab-stop bound')
  } finally {
    await state.dispose()
  }
}

export async function auditSpacing(page: Page): Promise<ManualFinding[]> {
  const state = await page.evaluateHandle(browserChecks, 'spacing' as const)
  try { return await state.evaluate(s => s.spacing()) }
  finally { await state.dispose() }
}

export async function auditBodyText(page: Page): Promise<ManualFinding[]> {
  const state = await page.evaluateHandle(browserChecks, 'bodyText' as const)
  try { return await state.evaluate(s => s.bodyText()) }
  finally { await state.dispose() }
}

export interface ComputedFinding extends ManualFinding { value: string }

export async function auditMotion(page: Page): Promise<ComputedFinding[]> {
  const state = await page.evaluateHandle(browserChecks, 'motion' as const)
  try { return await state.evaluate(s => s.motion()) }
  finally { await state.dispose() }
}

export async function auditReflow(page: Page): Promise<ComputedFinding[]> {
  const state = await page.evaluateHandle(browserChecks, 'reflow' as const)
  try { return await state.evaluate(s => s.reflow()) }
  finally { await state.dispose() }
}
