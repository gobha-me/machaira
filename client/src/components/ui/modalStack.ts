// Teleported dialogs share one foreground owner and one background snapshot.
// Closing a lower dialog must not restore the app while another is still open.
type ModalEntry = {
  root: HTMLElement
  openers: HTMLElement[]
  focusFirst: () => void
}
type Attributes = { inert: string | null; hidden: string | null }

const stack: ModalEntry[] = []
const background = new Map<Element, Attributes>()

function foreground(): ModalEntry | undefined {
  return stack[stack.length - 1]
}

export function isForeground(entry: ModalEntry | undefined): boolean {
  return !!entry && foreground() === entry
}

function restore(element: Element): void {
  const saved = background.get(element)
  if (!saved) return
  for (const [name, value] of [['inert', saved.inert], ['aria-hidden', saved.hidden]] as const) {
    if (value === null) element.removeAttribute(name)
    else element.setAttribute(name, value)
  }
  background.delete(element)
}

function synchronize(departing?: HTMLElement): void {
  const top = foreground()
  if (!top) {
    for (const element of background.keys()) restore(element)
    return
  }
  for (const entry of stack) entry.root.setAttribute('aria-modal', String(entry === top))
  for (const element of document.body.children) {
    if (element === departing || element.contains(top.root)) {
      restore(element)
      continue
    }
    if (!background.has(element)) {
      background.set(element, { inert: element.getAttribute('inert'), hidden: element.getAttribute('aria-hidden') })
    }
    element.setAttribute('inert', '')
    element.setAttribute('aria-hidden', 'true')
  }
}

function canFocus(element: HTMLElement): boolean {
  if (element === document.body || !element.isConnected || element.matches(':disabled') || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor)
    if (style.display === 'none' || style.visibility === 'hidden') return false
  }
  return true
}

export function activateModal(root: HTMLElement, opener: HTMLElement | null, focusFirst: () => void): ModalEntry {
  const openers = [...new Set([...(opener ? [opener] : []), ...(foreground()?.openers ?? [])])]
  const entry = { root, openers, focusFirst }
  stack.push(entry)
  synchronize()
  return entry
}

export function deactivateModal(entry: ModalEntry, { remainsMounted = false } = {}): void {
  const index = stack.indexOf(entry)
  if (index < 0) return
  const wasForeground = isForeground(entry)
  stack.splice(index, 1)
  restore(entry.root)
  synchronize(remainsMounted ? undefined : entry.root)
  if (!wasForeground) return

  const top = foreground()
  // A still-mounted panel can move focus to its visible controls.
  if (remainsMounted && !top) return
  for (const opener of entry.openers) {
    if (!canFocus(opener) || entry.root.contains(opener) || (top && !top.root.contains(opener))) continue
    opener.focus()
    if (document.activeElement === opener) return
  }
  if (top) top.focusFirst()
  else {
    const fallback = Array.from(document.body.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type="hidden"]), select, textarea, [tabindex]'
    )).find(element => element.tabIndex >= 0 && !entry.root.contains(element) && canFocus(element))
    fallback?.focus()
  }
}
