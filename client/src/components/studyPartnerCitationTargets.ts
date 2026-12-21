const selector = '.assistant-message :is(.scripture-reference, .citation-status)'
const minimumCenterDistance = 24
const goal = 44
const maximumExtension = 20

interface Target {
  element: HTMLElement
  box: DOMRect
  above: number
  below: number
  firstCenter: number
  lastCenter: number
  previous: Target[]
  next: Target[]
  height: number
  earliest: number
  latest: number
}

function sharesColumn(first: DOMRect, second: DOMRect): boolean {
  return first.left < second.right && second.left < first.right
}

export function fitCitationTargets(list: HTMLElement): void {
  const elements = [...list.querySelectorAll<HTMLElement>(selector)]
  for (const element of elements) {
    element.style.removeProperty('--citation-top')
    element.style.removeProperty('--citation-bottom')
  }
  const fixed = [...list.querySelectorAll('button, a:not(.scripture-reference)')]
    .flatMap(element => Array.from(element.getClientRects(), box => ({ box, link: element.matches('a') })))
  const targets: Target[] = []
  for (const element of elements) {
    const box = element.getBoundingClientRect()
    if (box.width === 0) continue
    let above = box.bottom - Math.max(box.height, goal)
    let below = box.top + Math.max(box.height, goal)
    let firstCenter = -Infinity
    let lastCenter = Infinity
    for (const { box: obstacle, link } of fixed) {
      const isAbove = obstacle.bottom <= box.top
      const isBelow = obstacle.top >= box.bottom
      if (sharesColumn(box, obstacle)) {
        if (isAbove) above = Math.max(above, obstacle.bottom)
        if (isBelow) below = Math.min(below, obstacle.top)
      }
      if (!link || (!isAbove && !isBelow)) continue
      const horizontalDistance = Math.abs(box.left + box.width / 2 - obstacle.left - obstacle.width / 2)
      if (horizontalDistance >= minimumCenterDistance) continue
      const clearance = Math.sqrt(minimumCenterDistance ** 2 - horizontalDistance ** 2)
      const center = obstacle.top + obstacle.height / 2
      if (isAbove) firstCenter = Math.max(firstCenter, center + clearance)
      if (isBelow) lastCenter = Math.min(lastCenter, center - clearance)
    }
    targets.push({
      element, box, above, below, firstCenter, lastCenter, height: box.height,
      previous: [], next: [], earliest: box.top, latest: box.top,
    })
  }
  targets.sort((first, second) => first.box.top - second.box.top)
  for (const [index, target] of targets.entries()) {
    for (let next = index + 1; next < targets.length; next++) {
      const neighbor = targets[next]!
      if (neighbor.box.top >= target.box.bottom + 2 * maximumExtension) break
      if (!sharesColumn(target.box, neighbor.box)) continue
      target.next.push(neighbor)
      neighbor.previous.push(target)
    }
  }

  // Reserve each following target's line box before giving spare room to
  // earlier targets. Their final positions can still move within that room.
  for (const target of targets) {
    let first = target.above
    for (const previous of target.previous) first = Math.max(first, previous.earliest + previous.height)
    let last = target.below
    for (const next of target.next) last = Math.min(last, next.box.top)
    // An ordinary inline link can be shorter than a line box. Keep the
    // citation's midpoint clear of it as well as keeping the edges clear.
    target.height = Math.max(target.box.height, Math.min(goal, last - first,
      2 * (last - target.firstCenter), 2 * (target.lastCenter - first)))
    target.earliest = Math.max(first, target.box.bottom - target.height, target.firstCenter - target.height / 2)
    target.latest = Math.min(target.box.top, target.below - target.height, target.lastCenter - target.height / 2)
  }
  for (let index = targets.length - 1; index >= 0; index--) {
    const target = targets[index]!
    for (const next of target.next) target.latest = Math.min(target.latest, next.latest - target.height)
  }

  for (const target of targets) {
    let first = target.earliest
    for (const previous of target.previous) first = Math.max(first, previous.earliest + previous.height)
    const centered = (target.box.top + target.box.bottom - target.height) / 2
    const top = Math.max(first, Math.min(target.latest, centered))
    target.earliest = top
    target.element.style.setProperty('--citation-top', `${Math.max(0, target.box.top - top)}px`)
    target.element.style.setProperty('--citation-bottom', `${Math.max(0, top + target.height - target.box.bottom)}px`)
  }
}
