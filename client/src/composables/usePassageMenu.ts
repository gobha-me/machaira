import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useReader } from '../stores/reader'
import { useSettings } from '../stores/settings'
import { crossReferencesForVerses } from '../utils/crossReferences'
import { hasNativeTextSelection } from '../utils/textSelection'
import {
  createLongPress,
  shouldSuppressNativeTouch,
  touchSelectionAction,
  type NativeTouchSuppression
} from '../utils/longPress'

const underlineStyles = ['solid', 'dashed', 'double', 'dotted'] as const

function highlightColorName(color: string): string {
  const value = color.trim()
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)?.[1]
  const rgb = /^rgba?\(\s*([\d.]+%?)[,\s]+([\d.]+%?)[,\s]+([\d.]+%?)\s*(?:[,/][^)]*)?\)$/i.exec(value)
  let channels: number[]
  if (hex) {
    const digits = hex.length < 5 ? [...hex].map((digit) => digit + digit).join('') : hex
    channels = [0, 2, 4].map((offset) => Number.parseInt(digits.slice(offset, offset + 2), 16))
  } else if (rgb) {
    channels = rgb.slice(1, 4).map((channel) => parseFloat(channel) * (channel.endsWith('%') ? 2.55 : 1))
  } else {
    // Preserve CSS colour names and show the stored colour value for other formats.
    return value
  }

  const [red, green, blue] = channels as [number, number, number]
  const brightest = Math.max(red, green, blue)
  const darkest = Math.min(red, green, blue)
  const range = brightest - darkest
  if (brightest < 28) return 'Black'
  if (darkest > 225) return 'White'
  if (range < 18) return 'Grey'

  const sector = brightest === red ? (green - blue) / range
    : brightest === green ? 2 + (blue - red) / range : 4 + (red - green) / range
  const hue = (sector * 60 + 360) % 360
  if (hue < 15 || hue >= 345) return (brightest + darkest) / 2 > 170 ? 'Pink' : 'Red'
  if (hue < 38) return 'Orange'
  if (hue < 57) return 'Gold'
  if (hue < 72) return 'Yellow'
  if (hue < 165) return 'Green'
  if (hue < 198) return 'Teal'
  if (hue < 265) return 'Blue'
  if (hue < 320) return 'Purple'
  return 'Pink'
}

interface UsePassageMenuOptions {
  visibleVerses?: () => readonly { n: number }[]
  // A tagged-word lookup never changes the verse selection.
  onWordTap?: (verse: number, strongs: string[], target: HTMLElement) => void | Promise<void>
  wordTapEnabled?: () => boolean
}

// Read and Study share verse-selection gestures, visual markers, and the floating action menu.
// The reader store owns the selection.
export function usePassageMenu(opts: UsePassageMenuOptions = {}) {
  const reader = useReader()
  const settings = useSettings()
  const monochrome = computed(() => settings.theme === 'eink')
  const highlightPresentations = computed(() => {
    const verses = opts.visibleVerses?.() ?? reader.loadedPassage?.verses ?? []
    const visibleColors = verses.map(({ n }) => reader.highlightColor(n)).filter(color => color !== null)
    const colors = [...new Set(visibleColors)].sort()
    return new Map(colors.map((color, index) => [color, {
      underline: underlineStyles[index % underlineStyles.length],
      label: colors.length > 1 ? '[' + (index + 1) + ']' : null,
      colorName: highlightColorName(color)
    }]))
  })

  function highlightPresentation(n: number) {
    const color = monochrome.value ? reader.highlightColor(n) : null
    return color ? highlightPresentations.value.get(color) : undefined
  }

  const menuPos = ref({ x: 0, y: 0 })
  // Starts dismissed: the selection lives in the shared store, so a screen can mount with one
  // already active (arriving from Search's openRef, or switching Read↔Study). Starting false
  // popped the menu at the clamped top-left corner with no gesture behind it — the opposite of
  // what #27 asked for. Only openAt() opens it.
  const menuDismissed = ref(true)
  let keyboardOpener: HTMLElement | null = null
  // The menu acts on the visible passage only; it never opens over a pending or failed one.
  const menuOpen = computed(() => reader.selectedVerse != null && !menuDismissed.value && !!reader.loadedPassage)

  const selectionLabel = computed(() => {
    if (reader.selectedVerse == null) return ''
    return reader.selectionRef
  })

  const selectionHighlighted = computed(
    () =>
      reader.selectedVerses.length > 0 && reader.selectedVerses.every((n) => reader.highlightColor(n))
  )
  const highlightActionAvailable = computed(() => reader.highlightsLoaded)
  const highlightActionLabel = computed(() => {
    if (highlightActionAvailable.value) return selectionHighlighted.value ? 'Unhighlight' : 'Highlight'
    return reader.highlightsLoadError !== null ? 'Highlights unavailable' : 'Highlights loading…'
  })

  const selectionCrossReferences = computed(() =>
    crossReferencesForVerses(reader.loadedPassage?.verses ?? [], reader.selectedVerses)
  )
  const crossReferencesAvailable = computed(() => selectionCrossReferences.value.length > 0)
  const crossReferencesReason = computed(
    () =>
      `No cross-references available in ${reader.moduleName ?? 'this translation'} for ${
        selectionLabel.value || 'this selection'
      }.`
  )

  // A highlight wins over the selection tint.
  function verseBg(n: number): string {
    if (monochrome.value) return 'transparent'
    const hl = reader.highlightColor(n)
    if (hl) return hl
    if (reader.selectedVerses.includes(n)) return 'color-mix(in oklab, var(--accent) 12%, transparent)'
    return 'transparent'
  }

  // Non-colour cues for the same states (#256): greyscale/e-ink panels and colour-blind readers
  // can't tell the tints apart. The classes stack, so a verse that is both highlighted and
  // selected shows the highlight underline inside the selection's dashed outline.
  function verseClass(n: number): Record<string, boolean> {
    return {
      'is-highlighted': !!reader.highlightColor(n),
      'is-selected': reader.selectedVerses.includes(n)
    }
  }

  function openAt(e: MouseEvent) {
    menuPos.value = { x: e.clientX, y: e.clientY }
    menuDismissed.value = false
  }

  function openAtPosition(position: { x: number; y: number }) {
    menuPos.value = position
    menuDismissed.value = false
  }

  function dismiss() {
    menuDismissed.value = true
    if (keyboardOpener?.isConnected) keyboardOpener.focus({ preventScroll: true })
    keyboardOpener = null
  }

  // Only verse numbers and the surrounding gutter select verses. In particular, the first
  // click of a prose double-click arrives before the browser creates its native word range.
  // Shift extends quietly and dismisses any menu anchored to the previous range.
  function onVerseClick(n: number, e: MouseEvent) {
    if (isProse(e)) return
    if (hasNativeTextSelection(e.currentTarget) || e.detail >= 2) return
    if (suppressesNativeTouchEvent(n)) return
    if (e.shiftKey && reader.selectedVerse != null) {
      reader.extendSelection(n)
      dismiss()
      return
    }
    reader.selectVerse(n)
    dismiss()
  }

  // Right click (also verse-number long-press on touch): the dedicated menu opener. Keep an existing range
  // intact when the click lands inside it — that's what makes Highlight/Note/Compare act on the
  // range — and start fresh only when it lands outside. selectedVerses is [] with nothing
  // selected, so a first right-click still selects; and because `n` is never the current lone
  // selection here, selectVerse's toggle-off branch can't fire from a right-click.
  function onVerseContext(n: number, e: MouseEvent) {
    // Leave the browser's Copy/Share menu intact for native word/phrase selections.
    if (nativeTextTouch || hasNativeTextSelection(e.currentTarget)) { dismiss(); return }
    e.preventDefault()
    if (suppressesNativeTouchEvent(n)) return
    if (!reader.selectedVerses.includes(n)) reader.selectVerse(n)
    openAt(e)
  }

  function onVerseKeydown(n: number, e: KeyboardEvent) {
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
    e.preventDefault()
    e.stopPropagation()
    if (!reader.selectedVerses.includes(n)) reader.selectVerse(n)
    keyboardOpener = e.currentTarget as HTMLElement
    const bounds = keyboardOpener.getBoundingClientRect()
    openAtPosition({ x: bounds.left, y: bounds.bottom })
    void nextTick(() => {
      if (keyboardOpener?.isConnected && menuOpen.value) {
        document.querySelector<HTMLElement>('.passage-actions button:not(:disabled)')?.focus()
      }
    })
  }

  // Mobile browsers do not expose Shift, and native context-menu timing varies by platform.
  // Own a movement-cancelled long press on verse numbers so touch users can extend a range
  // and open passage actions while leaving prose available for native text selection.
  let suppressNativeTouch: NativeTouchSuppression | null = null
  const longPress = createLongPress((verse, position) => {
    const action = touchSelectionAction(reader.selectedVerse, reader.selectedVerses, verse)
    if (action === 'extend') reader.extendSelection(verse)
    else if (action === 'select') reader.selectVerse(verse)
    suppressNativeTouch = { verse, until: Date.now() + 1200 }
    openAtPosition(position)
  })

  function suppressesNativeTouchEvent(verse: number): boolean {
    if (!suppressNativeTouch || Date.now() > suppressNativeTouch.until) {
      suppressNativeTouch = null
      return false
    }
    return shouldSuppressNativeTouch(suppressNativeTouch, verse)
  }

  let nativeTextTouch = false
  function onVersePointerDown(n: number, e: PointerEvent) {
    // Prose long-press belongs to the browser's text selection and copy handles.
    // Verse-number long-press retains the passage range gesture.
    const prose = e.target instanceof Element && e.target.closest('[data-selection-text]')
    nativeTextTouch = !!prose && e.pointerType === 'touch'
    if (prose) { longPress.cancel(); return }
    longPress.start(n, e)
  }

  function onVersePointerMove(e: PointerEvent) {
    longPress.move(e)
  }

  function onVersePointerEnd(e: PointerEvent) {
    longPress.end(e.pointerId)
  }

  function isProse(e: MouseEvent): boolean {
    return e.target instanceof Element && !!e.target.closest('[data-selection-text]')
  }

  // Prevent native range extension only on verse controls; prose keeps Shift+click selection.
  function onVerseMouseDown(e: MouseEvent) {
    if (e.shiftKey && !isProse(e)) e.preventDefault()
  }

  // Keep tagged-word lookups independent of verse selection, including Shift+click.
  let wordTapTimer: ReturnType<typeof setTimeout> | null = null
  function cancelWordTap() {
    if (wordTapTimer !== null) clearTimeout(wordTapTimer)
    wordTapTimer = null
  }
  function onWordClick(n: number, strongs: string[], e: MouseEvent) {
    cancelWordTap()
    if (hasNativeTextSelection(e.currentTarget) || e.detail >= 2) return
    if (e.shiftKey) return
    const target = e.currentTarget
    if (!(target instanceof HTMLElement)) return
    if (e.detail === 0) { void opts.onWordTap?.(n, strongs, target); return }
    if (opts.wordTapEnabled?.() === false) return
    // Let a native double-click finish before a mouse lookup opens its anchored card.
    // Keyboard activation remains immediate; native ranges win over this timer.
    wordTapTimer = setTimeout(() => {
      wordTapTimer = null
      if (opts.wordTapEnabled?.() !== false && !hasNativeTextSelection(target)) void opts.onWordTap?.(n, strongs, target)
    }, 500)
  }
  watch(() => [reader.moduleName, reader.book, reader.chapter, reader.data, reader.loadingChapter, reader.error], cancelWordTap, { flush: 'sync' })

  function onSelectionKey(e: KeyboardEvent) {
    if (e.key === 'Escape') cancelWordTap()
    const el = document.activeElement
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
    if (e.key === 'Escape' && reader.selectedVerse != null) {
      reader.clearSelection()
      dismiss()
    }
  }
  onMounted(() => window.addEventListener('keydown', onSelectionKey))
  onUnmounted(() => {
    window.removeEventListener('keydown', onSelectionKey)
    cancelWordTap()
    longPress.cancel()
  })

  // menuDismissed stays private — dismiss() is the only way to close the menu, so future work
  // added there can't apply on one screen and not the other.
  return {
    menuPos,
    menuOpen,
    selectionLabel,
    highlightActionAvailable,
    highlightActionLabel,
    highlightPresentation,
    monochrome,
    selectionCrossReferences,
    crossReferencesAvailable,
    crossReferencesReason,
    verseBg,
    verseClass,
    onVerseClick,
    onVerseContext,
    onVerseKeydown,
    onVerseMouseDown,
    onVersePointerDown,
    onVersePointerMove,
    onVersePointerEnd,
    onWordClick,
    dismiss
  }
}
