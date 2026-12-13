import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

export function useReadingPages(enabled: Ref<boolean>) {
  const viewport = ref<HTMLElement | null>(null)
  const page = ref(0)
  const count = ref(1)
  let firstVerse: number | undefined

  function layout() {
    const pane = viewport.value
    if (!enabled.value || !pane?.clientWidth) return
    const bounds = pane.getBoundingClientRect()
    const gap = parseFloat(getComputedStyle(pane).columnGap)
    return { pane, left: bounds.left, stride: bounds.width + gap, gap }
  }

  // A verse can straddle columns. Each fragment belongs to the column at its left edge.
  function pagesOf(element: Element, { pane, left, stride }: NonNullable<ReturnType<typeof layout>>) {
    const origin = left - pane.scrollLeft
    return Array.from(element.getClientRects())
      .filter(rect => rect.width > 0 && rect.height > 0)
      .map(rect => Math.floor((rect.left - origin + 1) / stride))
  }

  function verseText(verse: number) {
    return viewport.value?.querySelector(`[data-verse="${verse}"] [data-selection-text]`)
  }

  function showPage(index: number, view = layout()) {
    if (!view) return
    page.value = Math.max(0, Math.min(index, count.value - 1))
    view.pane.scrollLeft = page.value * view.stride
    view.pane.scrollTop = 0
    const first = Array.from(view.pane.querySelectorAll<HTMLElement>('[data-verse]')).find(verse => {
      const text = verse.querySelector('[data-selection-text]')
      return text && pagesOf(text, view).includes(page.value)
    })
    firstVerse = first ? Number(first.dataset.verse) : undefined
  }

  function showVerse(verse: number) {
    const view = layout()
    const text = verseText(verse)
    if (!view || !text) return
    const pages = pagesOf(text, view)
    if (pages.length && !pages.includes(page.value)) showPage(pages[0]!, view)
  }

  function refresh(start?: 'first' | 'last', verse?: number | null) {
    const view = layout()
    if (!view) return
    count.value = Math.max(1, Math.round((view.pane.scrollWidth + view.gap) / view.stride))
    if (start) {
      showPage(start === 'last' ? count.value - 1 : 0, view)
      if (verse != null) showVerse(verse)
      return
    }
    const anchor = firstVerse === undefined ? null : verseText(firstVerse)
    const pages = anchor ? pagesOf(anchor, view) : []
    showPage(pages.includes(page.value) ? page.value : pages[0] ?? page.value, view)
  }

  function onFocus(event: FocusEvent) {
    const view = layout()
    if (!view || !(event.target instanceof HTMLElement) || event.target === view.pane) return
    const index = pagesOf(event.target, view)[0]
    if (index !== undefined) showPage(index, view)
  }

  const reflow = () => refresh()
  watch([enabled, viewport], ([active, pane], _previous, onCleanup) => {
    if (!active || !pane) return
    const resize = new ResizeObserver(reflow)
    const mutations = new MutationObserver(reflow)
    resize.observe(pane)
    mutations.observe(pane, { childList: true, subtree: true })
    onCleanup(() => { resize.disconnect(); mutations.disconnect() })
  }, { flush: 'post' })
  onMounted(() => document.fonts?.addEventListener('loadingdone', reflow))
  onBeforeUnmount(() => document.fonts?.removeEventListener('loadingdone', reflow))

  return { viewport, page, count, showPage, showVerse, refresh, onFocus }
}
