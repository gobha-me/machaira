import type { Page } from '@playwright/test'

export interface ManualFinding { rule: string; node: string }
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
function browserChecks() {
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
  const focusables = Array.from(document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]'))
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && visible(el))
  const original = document.activeElement as HTMLElement | null
  const initial = new Map(focusables.filter(el => el !== original).map(el => [el, indicator(el)]))
  const scroll = [{ el: document.scrollingElement, x: scrollX, y: scrollY }, ...Array.from(document.querySelectorAll<HTMLElement>('*'))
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

  function motion() {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) throw new Error('Reduced motion is required')
    const briefFadeMs = 200
    const findings: ManualFinding[] = []
    const times = (list: string) => list.split(',').map(t => parseFloat(t) * (t.endsWith('ms') ? 1 : 1000))
    const metadata = ['offset', 'computedOffset', 'easing', 'composite']
    // Retain completed CSS animations for keyframe inspection even if the
    // screen took longer to become ready than the animation lasted.
    const style = document.createElement('style')
    style.textContent = '*, *::before, *::after { animation-fill-mode: both !important }'
    document.head.append(style)
    try {
      for (const animation of document.getAnimations()) {
        const effect = animation.effect
        if (!(effect instanceof KeyframeEffect) || !effect.target || animation instanceof CSSTransition) continue
        const timing = effect.getComputedTiming()
        if (!timing.activeDuration) continue
        const properties = effect.getKeyframes().flatMap(frame => Object.keys(frame).filter(key => !metadata.includes(key)))
        // Negative delays cannot offset a long fade or a positive hold.
        const total = Number(timing.activeDuration) + Math.max(0, timing.delay ?? 0) + Math.max(0, timing.endDelay ?? 0)
        if (total > briefFadeMs ||
            timing.iterations !== 1 || properties.some(key => key !== 'opacity')) {
          findings.push({ rule: 'animation', node: nodePath(effect.target) + (effect.pseudoElement ?? '') })
        }
      }
      for (const el of document.querySelectorAll('*')) {
        for (const pseudo of ['', '::before', '::after']) {
          const css = getComputedStyle(el, pseudo)
          if (pseudo && ['none', 'normal'].includes(css.content)) continue
          if (css.transitionDuration === '0s') continue
          // Inactive transitions don't appear in getAnimations(). CSS
          // repeats shorter duration and delay lists to match properties.
          const durations = times(css.transitionDuration)
          const delays = times(css.transitionDelay)
          if (css.transitionProperty.split(',').some((property, i) => {
            const duration = durations[i % durations.length]!
            return property.trim() !== 'none' && duration > 0 &&
              (property.trim() !== 'opacity' || duration + Math.max(0, delays[i % delays.length]!) > briefFadeMs)
          })) findings.push({ rule: 'transition', node: nodePath(el) + pseudo })
        }
      }
      return findings
    } finally {
      style.remove()
    }
  }
  return { step, finish, spacing, motion, limit: focusables.length ? focusables.length * 2 + 10 : 0 }
}

export async function auditFocus(page: Page): Promise<ManualFinding[]> {
  const state = await page.evaluateHandle(browserChecks)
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
  const state = await page.evaluateHandle(browserChecks)
  try { return await state.evaluate(s => s.spacing()) }
  finally { await state.dispose() }
}

// Desktop browser zoom halves the CSS layout viewport on both axes while
// retaining 1280 x 900 physical pixels. DPR alone wouldn't exercise reflow.
export const desktopZoom = { viewport: { width: 640, height: 450 }, deviceScaleFactor: 2 }

export async function auditMotion(page: Page): Promise<ManualFinding[]> {
  const state = await page.evaluateHandle(browserChecks)
  try { return await state.evaluate(s => s.motion()) }
  finally { await state.dispose() }
}
