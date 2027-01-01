<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { routerKey } from 'vue-router'
import { useReader, type ReaderViewport } from '../stores/reader'
import { useLibrary } from '../stores/library'
import { useUi } from '../stores/ui'
import { useSettings } from '../stores/settings'
import { useReadingPlan } from '../stores/readingPlan'
import { PLAN_DAYS } from '../services/plan'
import type { BookEntry, Note } from '../services/api'
import { useCompare } from '../composables/useCompare'
import { useWordStudy } from '../composables/useWordStudy'
import { useNotes } from '../composables/useNotes'
import { useNotes as useNotesStore } from '../stores/notes'
import { selectedScripture } from '../utils/textSelection'
import { moduleAccessibleName, moduleFullName, moduleLabel, moduleShortCode } from '../utils/moduleLabel'
import InlineNote from '../components/InlineNote.vue'
import NoteComposer from '../components/NoteComposer.vue'
import { usePassageMenu } from '../composables/usePassageMenu'
import { useReadAloud } from '../composables/useReadAloud'
import { useReadingPages } from '../composables/useReadingPages'
import { readerPlaybackKey, type ReaderPlayback } from '../composables/readerPlayback'
import { useReducedMotion } from '../composables/useReducedMotion'
import { useScheduledReading } from '../composables/useScheduledReading'
import { isLineBreak, segLead } from '../utils/text'
import { createSpokenWordPainter, spokenWordOffsets, spokenWordRange } from '../utils/spokenWordRange'
import PassageActions from '../components/PassageActions.vue'
import SpokenWordText from '../components/SpokenWordText.vue'
import TextSelectionActions from '../components/TextSelectionActions.vue'
import StrongsCard from '../components/StrongsCard.vue'
import CommentaryPanel from '../components/CommentaryPanel.vue'
import ComparePanel from '../components/ComparePanel.vue'
import ConnectionsPanel from '../components/ConnectionsPanel.vue'

const reader = useReader()
const router = inject(routerKey, null)
const library = useLibrary()
const ui = useUi()
const settings = useSettings()
const reducedMotion = useReducedMotion()
const plan = useReadingPlan()
const { requested: scheduledReading, requestedLabel: scheduledLabel, error: scheduledError, open: openScheduled } = useScheduledReading()

async function openTodayReading() {
  const first = plan.firstUnreadToday
  if (first && reader.moduleName) {
    stopListening()
    await openScheduled(first)
  }
}

async function chooseScheduledTranslation() {
  await closeTools()
  bookOpen.value = false
  transOpen.value = true
}

const versesStyle = computed(() => ({
  fontSize: 'calc(20px * var(--vs))',
  lineHeight: settings.lineHeight,
  letterSpacing: settings.extraSpacing ? '0.03em' : 'normal',
  wordSpacing: settings.extraSpacing ? '0.12em' : 'normal'
}))

const transOpen = ref(false)
const bookOpen = ref(false)
const bookPicker = ref<HTMLElement | null>(null)
const translationPicker = ref<HTMLElement | null>(null)

function onPickerFocus(event: FocusEvent) {
  if (!(event.target instanceof Node)) return
  if (!bookPicker.value?.contains(event.target)) bookOpen.value = false
  if (!translationPicker.value?.contains(event.target)) transOpen.value = false
}

const textSizeOpen = ref(false)
const textSizeControl = ref<HTMLElement | null>(null)
const textSizeButton = ref<HTMLButtonElement | null>(null)
const decreaseSizeButton = ref<HTMLButtonElement | null>(null)

function closeTextSize(restoreFocus = true) {
  textSizeOpen.value = false
  if (restoreFocus) textSizeButton.value?.focus({ preventScroll: true })
}

async function toggleTextSize() {
  if (textSizeOpen.value) {
    closeTextSize()
    return
  }
  bookOpen.value = false
  transOpen.value = false
  textSizeOpen.value = true
  await nextTick()
  if (textSizeOpen.value) decreaseSizeButton.value?.focus()
}

function onTextSizeOutside(event: MouseEvent) {
  if (textSizeOpen.value && event.target instanceof Node && !textSizeControl.value?.contains(event.target)) {
    closeTextSize(false)
  }
}

function onTextSizeEscape(event: KeyboardEvent) {
  if (textSizeOpen.value && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeTextSize()
  }
}

onMounted(() => {
  document.addEventListener('focusin', onPickerFocus)
  document.addEventListener('click', onTextSizeOutside, true)
  document.addEventListener('keydown', onTextSizeEscape, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('focusin', onPickerFocus)
  document.removeEventListener('click', onTextSizeOutside, true)
  document.removeEventListener('keydown', onTextSizeEscape, true)
})
const draftBook = ref<string | null>(null)
const activeTranslation = computed(() =>
  library.installedBibles.find((module) => module.name === reader.moduleName)
)
const translation = computed(() => activeTranslation.value ?? {
  name: reader.moduleName ?? 'Translation', abbreviation: '', description: ''
})
const activeTranslationLabel = computed(() => {
  const module = activeTranslation.value
  if (!module) return reader.moduleName ?? 'Translation'
  return `${moduleLabel(module)} — ${module.description} (${module.name})`
})

onMounted(() => {
  // Guard the init like Study already does. Screens are swapped, not kept alive, so a bare
  // init() re-ran loadChapter on every visit to Read — which nulls the selection and refetches
  // the chapter, so a range built in Study evaporated on the way back.
  if (!reader.ready) void reader.init()
})

const sectionLabels: Record<BookEntry['section'], string> = {
  ot: 'Old Testament',
  nt: 'New Testament',
  apocrypha: 'Apocrypha'
}

const grouped = computed(() => {
  const groups: { key: BookEntry['section']; label: string; books: BookEntry[] }[] = []
  for (const key of ['ot', 'nt', 'apocrypha'] as const) {
    const books = reader.books.filter((b) => b.section === key)
    if (books.length) groups.push({ key, label: sectionLabels[key], books })
  }
  return groups
})

const draftChapters = computed(() => {
  const code = draftBook.value ?? reader.book
  return reader.books.find((b) => b.code === code)?.chapters ?? 0
})

function openBookPicker() {
  draftBook.value = reader.book
  transOpen.value = false
  bookOpen.value = !bookOpen.value
}

function openTranslationPicker() {
  bookOpen.value = false
  transOpen.value = !transOpen.value
}

async function pickChapter(n: number) {
  const code = draftBook.value ?? reader.book
  if (!code) return
  if (code !== reader.book) {
    await reader.setBook(code, n)
  } else {
    await reader.setChapter(n)
  }
  bookOpen.value = false
  stopListening()
}

// ── Sequential chapter navigation: top/bottom controls and a horizontal swipe on touch ──
const bodyEl = ref<HTMLElement | null>(null)
const paged = computed(() => settings.effectiveReadingMode === 'pages')
const {
  viewport: readingEl, page, count: pageCount, showPage, showVerse: showPagedVerse,
  refresh: refreshPages, onFocus: onPageFocus
} = useReadingPages(paged)
function chapterLabel(target: { book: string; chapter: number } | null): string {
  if (!target) return ''
  const name = reader.books.find((b) => b.code === target.book)?.name ?? target.book
  return `${name} ${target.chapter}`
}
const previousChapterLabel = computed(() => chapterLabel(reader.previousChapter))
const nextChapterLabel = computed(() => chapterLabel(reader.nextChapter))

let readerMounted = true
function currentPassageAction() {
  const route = router?.currentRoute.value
  const anchor = reader.returnAnchor
  // A different history entry can have the same passage and keep this component mounted.
  return () => readerMounted && router?.currentRoute.value === route && reader.returnAnchor === anchor
}

async function goChapter(direction: -1 | 1) {
  const moved = await reader.stepChapter(direction, currentPassageAction())
  if (moved && bodyEl.value) bodyEl.value.scrollTop = 0
}

const SWIPE_MIN_DISTANCE = 60
const SWIPE_MAX_DURATION = 800
let swipeStart: { x: number; y: number; time: number } | null = null
function onSwipeStart(event: TouchEvent) {
  swipeStart = null
  if (paged.value || event.touches.length !== 1 || menuOpen.value || toolsOpen.value || bookOpen.value || transOpen.value) return
  const touch = event.touches[0]
  swipeStart = { x: touch.clientX, y: touch.clientY, time: Date.now() }
}
function onSwipeEnd(event: TouchEvent) {
  const start = swipeStart
  swipeStart = null
  // A verse-number long press can open the passage menu after touchstart.
  if (!start || event.changedTouches.length !== 1 || menuOpen.value) return
  // A long-press or drag that selected text is a selection gesture, not a page turn.
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed) return
  const touch = event.changedTouches[0]
  const dx = touch.clientX - start.x
  const dy = touch.clientY - start.y
  if (Date.now() - start.time > SWIPE_MAX_DURATION) return
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.5) return
  void goChapter(dx < 0 ? 1 : -1)
}
function onSwipeCancel() {
  swipeStart = null
}

async function pickModule(name: string) {
  transOpen.value = false
  await reader.setModule(name)
  stopListening()
}

// ── Listen: explicit browser/local/cloud providers, with verse follow-along ──
let listenedChapter: { book: string; chapter: number } | null = null
const {
  supported: hasTTS,
  active: listening,
  paused: audioPaused,
  preparing: preparingAudio,
  needsAudioGesture,
  preparedCount,
  preparationTarget,
  preparationProgress,
  currentVerse: spokenVerse,
  currentWord: spokenWord,
  completed: listeningComplete,
  chapterCompleted: listeningChapterComplete,
  error: listeningError,
  notice: listeningNotice,
  currentProvider: listeningProvider,
  progress: progressPct,
  canPrevious: canPlayPrevious,
  canNext: canPlayNext,
  toggle: toggleListen,
  togglePlayback: togglePlay,
  previous: playPrevious,
  next: playNext,
  stop: stopListening
} = useReadAloud({
  // Read once per start: snapshot the loaded passage whose verses are queued, so completion
  // credits the chapter that actually played rather than the reader's live coordinates.
  verses: () => {
    const passage = reader.loadedPassage
    listenedChapter = passage ? { book: passage.book, chapter: passage.chapter } : null
    return passage?.verses.map(verse => ({ ...verse, module: passage.module })) ?? []
  },
  startVerse: () => reader.selectedVerse,
  browserVoice: () => settings.browserVoiceURI ?? null,
  onComplete: (chapterComplete) => {
    // A natural end may be only a chapter tail; credit requires full playback.
    const listened = listenedChapter
    if (chapterComplete && plan.enabled && listened) plan.markChapterRead(listened.book, listened.chapter)
  }
})

const playbackLabel = computed(() => needsAudioGesture.value ? 'Tap to start audio'
  : listeningError.value ? 'Retry'
    : listeningComplete.value ? (listeningChapterComplete.value ? 'Replay chapter' : 'Replay read-aloud')
      : audioPaused.value ? 'Resume read-aloud' : 'Pause read-aloud')

// The simple navigation drives the same controller as the standard Listen bar.
const playback = inject(readerPlaybackKey, null)
const simplePlayback: ReaderPlayback = {
  state: computed(() => !listening.value ? 'listen'
    : needsAudioGesture.value ? 'start'
      : listeningError.value ? 'retry'
        : listeningComplete.value ? 'replay'
          : audioPaused.value ? 'resume' : 'pause'),
  unavailable: computed(() => {
    if (reader.loadingChapter || !reader.ready) return null
    if (reader.error) return 'chapter-error'
    if (scheduledReading.value) return 'scheduled-reading'
    if (!reader.loadedPassage?.verses.length) return 'no-verses'
    return hasTTS.value ? null : 'no-voice'
  }),
  available: computed(() => hasTTS.value && !!reader.loadedPassage?.verses.length && !scheduledReading.value),
  toggle: () => { if (simplePlayback.available.value) togglePlay() },
  stop: stopListening
}
if (playback) {
  playback.value = simplePlayback
  onBeforeUnmount(() => {
    if (playback.value === simplePlayback) playback.value = null
  })
}

// The verse being read aloud outranks both the highlight and the selection tint; everything
// else is the shared selection presentation (usePassageMenu).
function verseBg(n: number): string {
  if (monochrome.value) return 'transparent'
  if (isSpoken(n)) {
    return 'color-mix(in oklab, var(--accent) 18%, transparent)'
  }
  return baseVerseBg(n)
}

function isSpoken(n: number): boolean {
  return settings.followAlong && spokenVerse.value === n
}

// Tint precedence is follow-along > highlight > selection, but each state also carries its own
// non-colour marker so all three stay legible in greyscale/e-ink, even on one verse (#256):
// follow-along = left bar + inverted verse number, highlight = thick underline,
// selection = dashed outline + boxed verse number.
function verseClass(n: number): Record<string, boolean> {
  return { ...baseVerseClass(n), 'is-reading': isSpoken(n) }
}

const paintSpokenWord = createSpokenWordPainter()
if (paintSpokenWord) {
  watch(
    () => [spokenWord.value, settings.followAlong] as const,
    ([word, follow]) => {
      if (!word || !follow) {
        paintSpokenWord(null)
        return
      }
      const prose = selectionRoot.value?.querySelector(`[data-verse="${word.verse}"] [data-selection-text]`)
      const verseText = reader.data?.verses.find((v) => v.n === word.verse)?.text ?? ''
      paintSpokenWord(prose ? spokenWordRange(prose, { verseText, start: word.start, text: word.text }) : null)
    },
    { flush: 'post' }
  )
  onBeforeUnmount(() => paintSpokenWord(null))
}

// Footnotes pulled out of each verse, collected under the chapter (keyed by verse+label).
const chapterNotes = computed(() => {
  const out: { verse: number; label: string; text: string }[] = []
  if (!reader.loadedPassage) return out
  for (const v of reader.loadedPassage.verses) {
    for (const note of v.notes) out.push({ verse: v.n, label: note.label, text: note.text })
  }
  return out
})

// Strong's lookups stay anchored to the word or native selection. The verse menu can
// reveal tappable words even when the global Strong's-display setting is off.
const wordStudyOn = ref(false)
const toolsOpen = ref(false)
const toolsMedia = window.matchMedia('(max-width: 768px)')
const mobileTools = ref(toolsMedia.matches)
const readEl = ref<HTMLElement | null>(null)
const connectionsOpen = ref(false)
const toolsEl = ref<HTMLElement | null>(null)
const railCardsEl = ref<HTMLElement | null>(null)
const connectionsPanel = ref<InstanceType<typeof ConnectionsPanel> | null>(null)
const toolsToggleEl = ref<HTMLButtonElement | null>(null)
const toolsCloseEl = ref<HTMLButtonElement | null>(null)

let closeBlurredOnResize = false
let desktopVerse: { target: EventTarget | null, number: number } | null = null

function rememberDesktopVerse(event: FocusEvent, number: number) {
  desktopVerse = !toolsMedia.matches && toolsOpen.value ? { target: event.currentTarget, number } : null
}

function rememberCloseOnResize(event: FocusEvent) {
  // The desktop CSS can hide Close before the media-query callback runs.
  closeBlurredOnResize = event.relatedTarget === null && mobileTools.value && !toolsMedia.matches
}

function updateToolsLayout() {
  const current = document.activeElement
  const active = current === document.body && closeBlurredOnResize ? toolsCloseEl.value : current
  closeBlurredOnResize = false
  const mobile = toolsMedia.matches
  mobileTools.value = mobile
  const verse = desktopVerse
  desktopVerse = null
  // A verse reached on desktop takes precedence over reopening the phone drawer.
  if (mobile && toolsOpen.value && verse && active instanceof HTMLElement && active === verse.target) {
    toolsOpen.value = false
    requestAnimationFrame(() => {
      if (!toolsMedia.matches || toolsOpen.value || document.activeElement !== active ||
        !readingEl.value?.contains(active)) return
      if (paged.value) showPagedVerse(verse.number)
      else active.scrollIntoView?.({ behavior: 'instant', block: 'center', inline: 'nearest' })
    })
    return
  }
  if (!(active instanceof HTMLElement) || !toolsEl.value?.contains(active)) return

  requestAnimationFrame(() => {
    // Let the Teleport move the rail and respect any focus placed elsewhere meanwhile.
    if (document.activeElement !== document.body || mobileTools.value !== mobile) return

    if (toolsEl.value?.contains(active) && active.getClientRects().length &&
      getComputedStyle(active).visibility === 'visible') {
      active.focus({ preventScroll: true })
    } else if (!mobile && active === toolsCloseEl.value) {
      // The desktop rail can be empty. The current passage is still available in the reader toolbar.
      bookPicker.value?.querySelector('button')?.focus({ preventScroll: true })
    }
  })
}

onMounted(() => toolsMedia.addEventListener('change', updateToolsLayout))
onBeforeUnmount(() => toolsMedia.removeEventListener('change', updateToolsLayout))

async function openTools() {
  toolsOpen.value = true
  await nextTick()
  toolsCloseEl.value?.focus()
}

async function closeTools() {
  if (document.activeElement?.closest('.connections-card')) {
    await closeConnections()
    return
  }
  toolsOpen.value = false
  await nextTick()
  toolsToggleEl.value?.focus()
}

function onReadEscape() {
  if (bookOpen.value) bookPicker.value?.querySelector('button')?.focus()
  if (transOpen.value) translationPicker.value?.querySelector('button')?.focus()
  bookOpen.value = false
  transOpen.value = false
  toolsOpen.value = false
}
const {
  strongsKey,
  entry: strongsEntry,
  error: strongsError,
  loading: strongsLoading,
  tapWord,
  clear: clearWordStudy
} = useWordStudy()

const wordStudyCardOpen = computed(() =>
  wordStudyOn.value || (settings.showStrongs && (strongsEntry.value || strongsLoading.value || strongsError.value))
)
const textActions = ref<InstanceType<typeof TextSelectionActions> | null>(null)
function tapReaderWord(verse: number, keys: string[], target: HTMLElement) {
  textActions.value?.openWord(verse, keys, target)
}

// Results stay at the selected word; opening tools would reflow the passage and move focus.
async function selectionWordStudy(keys: string[]) {
  await tapWord(keys)
}

// Always render segments, including hidden Strong's metadata, so native selections can
// resolve the exact tagged words without substring guesses or replacing the prose DOM.

// Which of those words are actually tappable. The global Strong's setting lights up the whole
// chapter. The menu's "Word study" lights only the selected range, so the rest of the chapter
// reads as plain prose and the reveal follows the brought-forward passage; it falls back to the
// whole chapter once the selection clears, so an open word-study card is never a dead end.
function wordsTappableIn(n: number): boolean {
  if (settings.simpleMode) return false
  if (settings.showStrongs) return true
  if (!wordStudyOn.value) return false
  const vs = reader.selectedVerses
  return vs.length === 0 || vs.includes(n)
}

// Older browsers render the highlight inside the same prose and word buttons.
const fallbackWord = computed(() => {
  const word = spokenWord.value
  if (paintSpokenWord || !settings.followAlong || !word) return null
  const verse = reader.data?.verses.find((v) => v.n === word.verse)
  if (!verse) return null

  const tappable = wordsTappableIn(verse.n)
  const pieces = verse.segments.length ? verse.segments.map((segment, index) => {
    if (segment.kind === 'note') return { lead: '', text: '' }
    const lead = segLead(verse.segments, index)
    return segment.kind === 'word' && tappable
      ? { lead, text: segment.text }
      : { lead: '', text: lead + segment.text }
  }) : [{ lead: '', text: verse.text }]
  const renderedText = pieces.map(({ lead, text }) => lead + text).join('')
  const offsets = spokenWordOffsets(renderedText, { verseText: verse.text, start: word.start, text: word.text })
  if (!offsets) return null

  let end = 0
  const fragments = pieces.map(({ lead, text }) => {
    const start = end + lead.length
    end = start + text.length
    const from = Math.max(0, offsets.start - start)
    const to = Math.min(text.length, offsets.end - start)
    if (from >= to) return null
    return { before: text.slice(0, from), word: text.slice(from, to), after: text.slice(to) }
  })
  return { verse: verse.n, fragments }
})

function fallbackWordFragment(verse: number, index = 0) {
  const word = fallbackWord.value
  return word?.verse === verse ? word.fragments[index] : null
}

// Returned tags describe this chapter; their absence cannot establish module-wide support.
const chapterHasStrongs = computed(
  () => !!reader.loadedPassage?.verses.some((v) => v.segments?.some((s) => s.kind === 'word' && s.strongs.length > 0))
)

function openWordStudy() {
  wordStudyOn.value = true
  void openTools()
}

function closeWordStudy() {
  clearWordStudy()
  wordStudyOn.value = false
}

// Changing passage is not a word-study gesture. loadChapter clears the selection, so a sticky
// reveal would silently light up every word of a chapter the user never invoked it on.
watch(
  () => [reader.moduleName, reader.book, reader.chapter],
  () => {
    stopListening()
    if (!connectionsOpen.value) toolsOpen.value = false
    bookOpen.value = false
    transOpen.value = false
    if (wordStudyOn.value) closeWordStudy()
  }
)

// ── Compare: same capability as Study, surfaced as a rail card scoped to the selected verse ──
const compareOpen = ref(false)
const {
  focusLabel: compareFocusLabel,
  rows: compareRows,
  comparing,
  compareError,
  syncFromSelection: syncCompare
} = useCompare({ active: compareOpen, followSelection: true })

function openCompare() {
  // Set active first — loadCompare reads it synchronously.
  compareOpen.value = true
  void openTools().then(() => {
    if (railCardsEl.value) railCardsEl.value.scrollTop = 0
  })
  syncCompare()
}

function closeCompare() {
  compareOpen.value = false
}

// ── Commentary: shared capability, surfaced as a rail card scoped to the current chapter ──
const commentaryOpen = ref(false)
function openCommentary() {
  commentaryOpen.value = true
  void openTools()
}
function closeCommentary() {
  commentaryOpen.value = false
}

// Selection opens connections without moving keyboard focus away from the verse.
const returnButton = ref<HTMLButtonElement | null>(null)
watch([() => reader.selectedVerses.join(','), () => reader.loadedPassage], ([selection, passage], [, previous]) => {
  if (reader.onDetour && passage && passage !== previous) {
    // A linked passage can arrive with a selected verse. On phones reveal the
    // destination in the Reader and move focus only if its tools panel owned it.
    if (mobileTools.value) {
      const focused = document.activeElement
      toolsOpen.value = false
      if (focused?.closest('#passage-tools')) {
        void nextTick(() => {
          if (document.activeElement === focused || document.activeElement === document.body) {
            returnButton.value?.focus({ preventScroll: true })
          }
        })
      }
    }
    return
  }
  if (selection && !settings.simpleMode) {
    connectionsOpen.value = true
    toolsOpen.value = true
  }
})
async function openConnections() {
  connectionsOpen.value = true
  toolsOpen.value = true
  await nextTick()
  connectionsPanel.value?.focus()
}
async function closeConnections() {
  connectionsOpen.value = false
  toolsOpen.value = false
  await nextTick()
  focusReadingVerse()
}
function focusReadingVerse() {
  const selector = reader.selectedVerse === null ? 'button.vnum' : `[aria-label="Select verse ${reader.selectedVerse}"]`
  readingEl.value?.querySelector<HTMLButtonElement>(selector)?.focus()
}
function scrollToConnection(verse: number | null) {
  void nextTick(() => {
    if (verse === null) return
    if (paged.value) showPagedVerse(verse)
    else readingEl.value?.querySelector(`[aria-label="Select verse ${verse}"]`)?.scrollIntoView?.({ block: 'nearest' })
  })
}

// Notes keep the shared outbox and undo history; only their presentation is inline.
const notes = useNotesStore()
const {
  anchor: noteAnchor, anchorPassage, anchorSelection: anchorNoteSelection,
  title: noteTitle, body: noteBody, savedNote, error: noteError, saving: noteSaving,
  save: saveNote, discard: discardDraft, hasDraft: hasNoteDraft, openNote, noteVerses
} = useNotes({ surface: 'read', retainAnchorWhileEmpty: true })
const composerOpen = ref(hasNoteDraft.value || noteSaving.value)
const composer = ref<InstanceType<typeof NoteComposer> | null>(null)
// Keep one editor mounted in a detached Teleport host. Moving this host into the
// passage lets the Note gesture focus it synchronously, without private Vue flush
// APIs, an editor per verse, or waiting for a conditional mount on nextTick.
const composerHost = ref<HTMLElement | null>(null)
onMounted(() => { composerHost.value = document.createElement('div') })
onBeforeUnmount(() => composerHost.value?.remove())
const expandedNotes = ref<string[]>([])
const inlineError = ref<string | null>(null)
const verseNumbers = computed(() => reader.loadedPassage?.verses.map((verse) => verse.n) ?? [])
const filedNote = computed(() => notes.list.find((note) => note.id === savedNote.value?.id))
const noteLocations = computed(() => new Map(
  [...notes.list, ...notes.deleted].map((note) => [note.id, noteVerses(note)])
))
const composerVerse = computed(() => {
  // Keep an unfinished draft reachable after navigation, with its original reference
  // visibly labelled, rather than silently filing it under the new chapter.
  return noteVerses({ refs: [noteAnchor.value] }).at(-1) ?? verseNumbers.value.at(-1)
})
function placeNoteComposer() {
  const host = composerHost.value
  const verse = readingEl.value?.querySelector(`[data-verse="${composerVerse.value}"]`)
  if (!host) return
  if (!composerOpen.value || !verse) { host.remove(); return }
  // Avoid reinserting a focused editor when only its props have changed.
  if (verse.nextElementSibling !== host) verse.after(host)
}
watch([composerOpen, composerHost, composerVerse, () => reader.data], placeNoteComposer, { flush: 'post' })

function noteDeleted(note: Note) {
  const verses = noteVerses(note)
  // A request may finish after the reader has moved to another selection. Only
  // clear presentation belonging to the deleted note; saved highlights are separate.
  if (reader.selectedVerses.some((verse) => verses.includes(verse))) {
    dismiss()
    reader.clearSelection()
  }
  const selection = window.getSelection()
  const selected = selectionRoot.value && selectedScripture(selectionRoot.value, selection)
  if (selected && verses.some((verse) => verse >= selected.verseStart && verse <= selected.verseEnd)) {
    selection?.removeAllRanges()
  }
}
// The inline component is unmounted before its async delete handler resumes.
// Observe the acknowledged deletion here so cleanup survives that unmount.
watch(() => [...notes.deleted], (deleted, previous) => {
  const previousIds = new Set(previous.map((note) => note.id))
  deleted.filter((note) => !previousIds.has(note.id)).forEach(noteDeleted)
})
function notesOnVerse(verse: number) {
  return notes.list.filter((note) => noteLocations.value.get(note.id)?.includes(verse))
}
function expandedAt(verse: number) {
  return notes.list.filter((note) => expandedNotes.value.includes(note.id) && noteLocations.value.get(note.id)?.at(-1) === verse)
}
function deletedAt(verse: number) {
  return notes.deleted.filter((note) => noteLocations.value.get(note.id)?.at(-1) === verse)
}
async function revealNotes(verse: number) {
  const ids = notesOnVerse(verse).map((note) => note.id)
  expandedNotes.value = [...new Set([...expandedNotes.value, ...ids])]
  await nextTick()
  const entry = [...(readingEl.value?.querySelectorAll<HTMLElement>('[data-note-id]') ?? [])]
    .find((element) => element.dataset.noteId === ids[0])
  entry?.querySelector('button')?.focus()
  entry?.scrollIntoView?.({ block: 'nearest' })
}
async function undoNote(id: string) {
  inlineError.value = null
  try {
    await notes.undoRemove(id)
    if (notes.currentId) expandedNotes.value.push(notes.currentId)
  } catch (cause) {
    inlineError.value = `Could not restore note: ${(cause as Error).message}`
  }
}
watch(savedNote, (note) => {
  if (note) expandedNotes.value.push(note.id)
  if (!noteBody.value && !noteTitle.value) composerOpen.value = false
})

function discardNote() {
  if (noteSaving.value) return
  const verse = composerVerse.value
  discardDraft()
  composerOpen.value = false
  readingEl.value?.querySelector<HTMLButtonElement>(`[data-verse="${verse}"] .vnum`)?.focus()
}

const selectionRoot = ref<HTMLElement | null>(null)
function selectionNote(reference: string, quote: string) {
  anchorNoteSelection(reference, quote)
  showNoteComposer()
}
function showNoteComposer() {
  composerOpen.value = true
  toolsOpen.value = false
  dismiss()
  window.getSelection()?.removeAllRanges()
  placeNoteComposer()
  composer.value?.focus(noteBody.value)
}

// ── Passage action menu: floating keystone entry (shared PassageActions component) ──
// Gestures, menu state and the selection's presentation come from usePassageMenu, so Read and
// Study can't drift apart. Only the word lookup is per-surface: here it fills the rail card.
const {
  menuPos,
  menuOpen,
  selectionLabel,
  highlightActionAvailable,
  highlightActionLabel,
  highlightPresentation,
  monochrome,
  verseBg: baseVerseBg,
  verseClass: baseVerseClass,
  onVerseClick,
  onVerseContext,
  onVerseKeydown,
  onVerseMouseDown,
  onVersePointerDown,
  onVersePointerMove,
  onVersePointerEnd,
  onWordClick,
  dismiss
} = usePassageMenu({ onWordTap: tapReaderWord, wordTapEnabled: () => settings.tapWordForTools })

let lastPageChapter: { module: string; book: string; chapter: number } | null = null
let renderedPassage: typeof reader.loadedPassage = null
const anchorLabel = computed(() => {
  const anchor = reader.onDetour ? reader.returnAnchor : null
  return anchor ? `${anchor.bookName} ${anchor.chapter}${anchor.verse === null ? '' : `:${anchor.verse}`}` : ''
})
const returning = ref(false)
const returnError = ref('')
const returnedVerse = ref<number | null>(null)
let highlightTimer: ReturnType<typeof setTimeout> | undefined
let lastScrollTop = 0
let detourProgress = 0
let scrollIntentUntil = 0

function verseInView(verse: Element): boolean {
  const pane = paged.value ? readingEl.value : bodyEl.value
  const bounds = pane?.getBoundingClientRect()
  if (!bounds) return false
  return Array.from(verse.getClientRects()).some(rect => rect.height > 0 &&
    rect.bottom > bounds.top && rect.top < bounds.bottom &&
    rect.right > bounds.left && rect.left < bounds.right)
}

function viewport(): ReaderViewport | null {
  const body = bodyEl.value
  if (!body || !renderedPassage || renderedPassage !== reader.loadedPassage) return null
  const selected = readingEl.value?.querySelector<HTMLElement>(`[data-verse="${reader.selectedVerse}"]`)
  const position = selected && verseInView(selected) ? selected
    : Array.from(readingEl.value?.querySelectorAll<HTMLElement>('[data-verse]') ?? []).find(verseInView)
  const verse = position?.dataset.verse
  return { mode: paged.value ? 'pages' : 'scroll', offset: paged.value ? page.value : body.scrollTop,
    verse: verse ? Number(verse) : null }
}

const stopTrackingViewport = reader.trackViewport(viewport)
onBeforeUnmount(() => {
  readerMounted = false
  const view = viewport()
  if (view) reader.rememberViewport(view.mode, view.offset, view.verse)
  stopTrackingViewport()
  clearTimeout(highlightTimer)
})

function noteReadingScroll(event: Event) {
  if (event instanceof KeyboardEvent &&
    (!['ArrowDown', 'PageDown', 'End', ' '].includes(event.key) ||
      (event.target instanceof Element && (event.target.closest('input, textarea, select, [contenteditable]') ||
        (event.key === ' ' && event.target.closest('button, a')))))) return
  if (event instanceof PointerEvent && event.target !== bodyEl.value) return
  scrollIntentUntil = performance.now() + 1000
}

function readThroughDetour() {
  const body = bodyEl.value
  if (!body || !anchorLabel.value || paged.value) return
  const movement = body.scrollTop - lastScrollTop
  lastScrollTop = body.scrollTop
  if (performance.now() > scrollIntentUntil) return
  detourProgress = Math.max(0, detourProgress + movement)
  const atEnd = body.scrollHeight - body.clientHeight - body.scrollTop <= 2
  if (detourProgress >= body.clientHeight * 0.75 || (atEnd && detourProgress >= 32)) reader.adoptReadingPlace()
}

async function stayHere() {
  const verse = viewport()?.verse
  reader.adoptReadingPlace()
  await nextTick()
  readingEl.value?.querySelector<HTMLElement>(verse ? `[aria-label="Select verse ${verse}"]` : 'h1')
    ?.focus({ preventScroll: true })
}

async function returnToAnchor() {
  const anchor = reader.returnAnchor
  if (!anchor || returning.value) return
  const isCurrent = currentPassageAction()
  returning.value = true
  returnError.value = ''
  try {
    const result = await reader.openRoute({
      moduleName: anchor.moduleName, book: anchor.book, chapter: anchor.chapter,
      verseStart: anchor.verse, verseEnd: anchor.verse
    }, isCurrent, { intent: 'return' })
    if (!result.ok) {
      if (isCurrent()) returnError.value = result.error
      return
    }
    await nextTick()
    if (!readerMounted) return
    const verse = readingEl.value?.querySelector<HTMLElement>(`[data-verse="${anchor.verse}"]`)
    const button = verse?.querySelector<HTMLButtonElement>('.vnum')
    if (paged.value) {
      if (anchor.mode === 'pages') showPage(anchor.offset)
      if (anchor.verse !== null) showPagedVerse(anchor.verse)
    } else {
      if (bodyEl.value && anchor.mode === 'scroll') bodyEl.value.scrollTop = anchor.offset
      if (verse && !verseInView(verse)) button?.scrollIntoView?.({ block: 'center' })
    }
    button?.focus({ preventScroll: true })
    returnedVerse.value = anchor.verse
    clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => { returnedVerse.value = null }, 2000)
  } finally {
    returning.value = false
  }
}

watch(
  [paged, () => reader.loadedPassage, readingEl, bodyEl],
  ([enabled, passage, reading, body]) => {
    if (!passage || !reading || !body) return
    if (renderedPassage !== passage) {
      returnedVerse.value = null
      returnError.value = ''
      scrollIntentUntil = 0
      detourProgress = 0
    }
    const offset = renderedPassage === null ? reader.viewportOffset(enabled ? 'pages' : 'scroll') : null
    if (enabled) {
      const lastPage = lastPageChapter?.module === passage.module && lastPageChapter.book === passage.book &&
        lastPageChapter.chapter === passage.chapter
      refreshPages(lastPage ? 'last' : 'first', reader.selectedVerse)
      if (offset !== null) showPage(offset)
    } else if (offset !== null) {
      body.scrollTop = offset
    } else if (renderedPassage !== passage) {
      body.scrollTop = 0
      if (reader.selectedVerse !== null) {
        reading.querySelector('[aria-label="Select verse ' + reader.selectedVerse + '"]')
          ?.scrollIntoView?.({ block: 'nearest' })
      }
    }
    renderedPassage = passage
    lastScrollTop = body.scrollTop
  },
  { flush: 'post' }
)
watch(
  () => [settings.textScale, settings.lineHeight, settings.readerFont, settings.extraSpacing, settings.verseLayout],
  () => refreshPages(),
  { flush: 'post' }
)
watch(
  [spokenVerse, () => settings.followAlong, paged],
  ([verse, follow, enabled]) => {
    if (enabled && follow && verse !== null) showPagedVerse(verse)
  },
  { flush: 'post' }
)

let turningChapter = false
async function turnPage(direction: -1 | 1) {
  if (!paged.value || !reader.loadedPassage || turningChapter) return
  const active = document.activeElement
  if (active !== readingEl.value && readingEl.value?.contains(active)) {
    readingEl.value.focus({ preventScroll: true })
  }
  const next = page.value + direction
  if (next >= 0 && next < pageCount.value) {
    showPage(next)
    if (direction === 1 && anchorLabel.value) reader.adoptReadingPlace()
    return
  }
  const target = direction === 1 ? reader.nextChapter : reader.previousChapter
  if (!target) return
  turningChapter = true
  if (direction === -1) lastPageChapter = { module: reader.loadedPassage.module, ...target }
  try {
    await goChapter(direction)
    await nextTick()
  } finally {
    turningChapter = false
    lastPageChapter = null
  }
}

const inlineNotes = ref<InstanceType<typeof InlineNote>[]>([])
function pageGesturePaused() {
  if (composerOpen.value || menuOpen.value || bookOpen.value || transOpen.value || textSizeOpen.value ||
      textActions.value?.isOpen || inlineNotes.value.some(note => note.editing)) return true
  // The phone drawer can be closed while its cards stay mounted.
  return mobileTools.value
    ? toolsOpen.value
    : connectionsOpen.value || wordStudyCardOpen.value
}

let pagePointer: { x: number; y: number; time: number } | null = null
function onPagePointerDown(event: PointerEvent) {
  pagePointer = paged.value && event.isPrimary && event.button === 0 && !pageGesturePaused()
    ? { x: event.clientX, y: event.clientY, time: Date.now() } : null
}

function onPageClick(event: MouseEvent) {
  const pointer = pagePointer
  pagePointer = null
  if (!pointer || !readingEl.value || pageGesturePaused() || event.detail !== 1 || event.shiftKey ||
      event.ctrlKey || event.altKey || event.metaKey || !window.getSelection()?.isCollapsed ||
      !(event.target instanceof Element) || event.target.closest('button, a, input, textarea, select, form, .noteref')) return
  // A long press or drag may end in the zone without being a tap.
  if (Date.now() - pointer.time > 400 || Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 10) return
  const bounds = readingEl.value.getBoundingClientRect()
  const fraction = (event.clientX - bounds.left) / bounds.width
  if (fraction >= 1 / 3 && fraction <= 2 / 3) return
  event.preventDefault()
  event.stopPropagation()
  void turnPage(fraction < 1 / 3 ? -1 : 1)
}

function onPageKey(event: KeyboardEvent) {
  noteReadingScroll(event)
  if (!paged.value || event.defaultPrevented || pageGesturePaused() || event.isComposing || event.altKey ||
      event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement)) return
  if ((event.shiftKey && event.key !== ' ') || event.target.closest('input, textarea, select, [contenteditable="true"]')) return
  let direction: -1 | 1
  switch (event.key) {
    case 'PageDown': case 'ArrowRight': case 'ArrowDown': direction = 1; break
    case 'PageUp': case 'ArrowLeft': case 'ArrowUp': direction = -1; break
    case ' ':
      if (event.target.closest('button, a')) return
      direction = event.shiftKey ? -1 : 1
      break
    default: return
  }
  event.preventDefault()
  void turnPage(direction)
}

function panelTabBounds(panel: Element) {
  const stops = Array.from(panel.querySelectorAll<HTMLElement>(
    'button, a[href], input, select, textarea, [tabindex]'
  )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') &&
    el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
  const first = stops[0]
  const last = stops.at(-1)
  return first && last ? [{ panel, first, last }] : []
}

// Leave Tab within each panel to the browser. Move focus across panels at their edges.
function wrapPanelTab(event: KeyboardEvent, panel: Element, peek: Element | null = null) {
  const panels = [...panelTabBounds(panel), ...(peek ? panelTabBounds(peek) : [])]
  if (!panels.length) return
  const active = document.activeElement
  const index = panels.findIndex(({ panel }) => panel.contains(active))
  const current = panels[index]
  if (current && active !== (event.shiftKey ? current.first : current.last)) return
  const nextIndex = index < 0 ? (event.shiftKey ? panels.length - 1 : 0)
    : (index + (event.shiftKey ? -1 : 1) + panels.length) % panels.length
  const next = panels[nextIndex]
  const target = event.shiftKey ? next.last : next.first
  event.preventDefault()
  target.focus()
}

function onReaderKey(event: KeyboardEvent) {
  if (event.target === document.body) onPageKey(event)
  if (event.defaultPrevented || (event.key !== 'Tab' && event.key !== 'Escape')) return
  const drawer = toolsOpen.value && mobileTools.value
  // Escape from the teleported toolbar restores the verse via usePassageMenu.
  if (event.key === 'Escape') {
    if (menuOpen.value && drawer) toolsOpen.value = false
    return
  }
  if (menuOpen.value) {
    const menu = document.querySelector('.passage-actions')
    if (menu) wrapPanelTab(event, menu)
  } else if (drawer && toolsEl.value) {
    const peek = document.querySelector('#study-partner .partner-peek')
    wrapPanelTab(event, toolsEl.value, peek)
  }
}

onMounted(() => document.addEventListener('keydown', onReaderKey))
onBeforeUnmount(() => document.removeEventListener('keydown', onReaderKey))

function menuWordStudy() {
  openWordStudy()
  dismiss()
}
function menuCompare() {
  openCompare()
  dismiss()
}
function menuCommentary() {
  openCommentary()
  dismiss()
}
function menuCrossReferences() {
  void openConnections()
  dismiss()
}
function menuHighlight() {
  if (!highlightActionAvailable.value) return
  void reader.toggleHighlightRange(reader.selectedVerses)
  dismiss()
}
function menuNote() {
  anchorPassage(reader.currentRef)
  showNoteComposer()
}
</script>

<template>
  <!-- Empty state: nothing installed -->
  <div
    v-if="reader.ready && reader.installedBibles.length === 0"
    class="empty-screen"
    :class="{ 'simple-empty': settings.simpleMode }"
  >
    <div class="empty-card">
      <div class="empty-mark" />
      <h2 class="serif">
        No translations yet
      </h2>
      <p>Download a translation in the Library to start reading.</p>
      <button
        class="empty-btn"
        @click="ui.go('library')"
      >
        Open the Library →
      </button>
    </div>
  </div>

  <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -- Handle Escape bubbling from reader controls without making the container a focus target. -->
  <div
    v-else
    ref="readEl"
    class="read"
    :class="{ 'ink-theme': settings.theme === 'ink', 'simple-read': settings.simpleMode }"
    @keydown.esc="onReadEscape"
  >
    <!-- top bar -->
    <div class="topbar">
      <div
        ref="bookPicker"
        class="pick"
      >
        <button
          class="chip hover-line"
          :title="scheduledLabel ?? `${reader.bookName} ${reader.chapter}`"
          aria-controls="reader-book-picker"
          :aria-expanded="bookOpen"
          @click="openBookPicker"
        >
          <span class="chip-label">{{ scheduledLabel ?? `${reader.bookName} ${reader.chapter}` }}</span>
          <span class="caret">▾</span>
        </button>
        <div
          v-if="bookOpen"
          id="reader-book-picker"
          class="panel book-panel"
        >
          <div class="book-cols">
            <div class="book-list">
              <template
                v-for="g in grouped"
                :key="g.key"
              >
                <div class="book-group-label">
                  {{ g.label }}
                </div>
                <button
                  v-for="b in g.books"
                  :key="b.code"
                  class="book-item hover-soft"
                  :class="{ active: (draftBook ?? reader.book) === b.code }"
                  :aria-pressed="(draftBook ?? reader.book) === b.code"
                  @click="draftBook = b.code"
                >
                  {{ b.name }}
                </button>
              </template>
            </div>
            <div class="chapter-grid">
              <button
                v-for="n in draftChapters"
                :key="n"
                class="chapter-cell"
                :class="{ active: (draftBook ?? reader.book) === reader.book && n === reader.chapter }"
                :aria-current="(draftBook ?? reader.book) === reader.book && n === reader.chapter ? 'true' : undefined"
                @click="pickChapter(n)"
              >
                {{ n }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div
        ref="translationPicker"
        class="pick trans-pick"
      >
        <button
          class="chip chip-accent hover-line"
          :title="activeTranslationLabel"
          :aria-label="moduleAccessibleName(translation, library.installedBibles)"
          aria-description="Choose translation"
          aria-controls="reader-translation-picker"
          :aria-expanded="transOpen"
          @click="openTranslationPicker"
        >
          <span class="chip-label chip-code">{{ moduleShortCode(translation, library.installedBibles) }}</span>
          <span class="chip-label chip-full-name">{{ moduleFullName(translation) }}</span>
          <span
            class="caret"
            aria-hidden="true"
          >▾</span>
        </button>
        <div
          v-if="transOpen"
          id="reader-translation-picker"
          class="panel trans-panel"
        >
          <button
            v-for="m in library.installedBibles"
            :key="m.name"
            class="trans-item hover-soft"
            :title="`${m.name} — ${m.description}`"
            :aria-label="moduleAccessibleName(m, library.installedBibles)"
            :aria-current="reader.moduleName === m.name ? 'true' : undefined"
            @click="pickModule(m.name)"
          >
            <span
              class="trans-mark"
              :style="{ background: reader.moduleName === m.name ? 'var(--accent)' : 'transparent' }"
            />
            <template v-if="(m.description?.trim() || moduleShortCode(m, library.installedBibles) !== moduleShortCode(m)) && moduleShortCode(m, library.installedBibles).toLowerCase() !== moduleFullName(m).toLowerCase()">
              <span class="trans-tag">{{ moduleShortCode(m, library.installedBibles) }}</span>{{ ' ' }}<span class="trans-name">{{ moduleFullName(m) }}</span>
            </template>
            <span
              v-else
              class="trans-tag"
            >{{ moduleFullName(m) }}</span>
          </button>
          <div
            v-if="!settings.simpleMode"
            class="trans-foot"
          >
            <button
              class="link"
              @click="transOpen = false; ui.go('study')"
            >
              Compare translations side by side →
            </button>
          </div>
        </div>
      </div>

      <div class="spacer" />
      <button
        v-if="!settings.simpleMode"
        class="ghost hover-ink"
        @click="ui.go('study')"
      >
        Study this chapter
      </button>
      <div
        ref="textSizeControl"
        class="text-size-control"
      >
        <button
          ref="textSizeButton"
          type="button"
          class="text-size-button hover-ink"
          aria-label="Text size"
          :aria-expanded="textSizeOpen"
          aria-controls="reader-text-size"
          @click="toggleTextSize"
        >
          {{ settings.simpleMode ? 'Text size' : 'Aa' }}
        </button>
        <div
          v-if="textSizeOpen"
          id="reader-text-size"
          class="text-size-popover"
          role="group"
          aria-label="Scripture text size"
        >
          <button
            ref="decreaseSizeButton"
            type="button"
            class="text-size-step hover-soft"
            aria-label="Decrease scripture text size"
            @click="settings.bumpTextScale(-0.05)"
          >
            {{ settings.simpleMode ? 'Smaller' : '–' }}
          </button>
          <span aria-live="polite">{{ settings.textScalePct }}</span>
          <button
            type="button"
            class="text-size-step hover-soft"
            aria-label="Increase scripture text size"
            @click="settings.bumpTextScale(0.05)"
          >
            {{ settings.simpleMode ? 'Larger' : '+' }}
          </button>
        </div>
      </div>
      <button
        v-if="settings.simpleMode"
        type="button"
        class="simple-add-note"
        :disabled="!reader.loadedPassage?.verses.length"
        @click="menuNote"
      >
        Add note
      </button>
      <button
        v-if="!settings.simpleMode"
        ref="toolsToggleEl"
        class="tools-toggle hover-line"
        aria-controls="passage-tools"
        :aria-expanded="toolsOpen"
        @click="toolsOpen ? closeTools() : openTools()"
      >
        Tools
      </button>
      <button
        v-if="!settings.simpleMode"
        class="listen"
        :class="{ disabled: !hasTTS }"
        :disabled="!hasTTS || !!scheduledReading || !reader.loadedPassage?.verses.length"
        :aria-pressed="listening"
        :title="hasTTS ? 'Read aloud' : 'Configure a read-aloud provider in Settings'"
        @click="toggleListen"
      >
        Listen
      </button>
    </div>

    <div
      v-if="anchorLabel"
      class="reader-return"
    >
      <div
        class="reader-return-controls"
        role="group"
        :aria-label="`Return to ${anchorLabel}`"
      >
        <button
          ref="returnButton"
          type="button"
          :aria-disabled="returning || undefined"
          @click="returnToAnchor"
        >
          <span aria-hidden="true">←</span> Back to {{ anchorLabel }}
        </button>
        <button
          type="button"
          :aria-label="`Stay here, dismiss return to ${anchorLabel}`"
          title="Stay here"
          @click="stayHere"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <p
        v-if="returnError"
        role="status"
      >
        {{ returnError }}
      </p>
    </div>

    <!-- body -->
    <div
      ref="bodyEl"
      class="body"
      :class="{ paged }"
      @touchstart.passive="onSwipeStart"
      @touchend="onSwipeEnd"
      @touchcancel="onSwipeCancel"
      @wheel.passive="noteReadingScroll"
      @touchmove.passive="noteReadingScroll"
      @pointerdown="noteReadingScroll"
      @scroll.passive="readThroughDetour"
    >
      <div
        class="cols"
        :style="paged ? { '--reading-width': settings.maxLineWidth + 'px' } : undefined"
      >
        <nav
          v-if="paged"
          class="page-navigation"
          aria-label="Page navigation"
        >
          <button
            class="chapter-step"
            type="button"
            aria-label="Previous page"
            :disabled="!reader.loadedPassage || (page === 0 && !reader.previousChapter)"
            @click="turnPage(-1)"
          >
            ←
          </button>
          <span
            v-if="reader.loadedPassage"
            role="status"
            aria-atomic="true"
          ><span class="sr-only">{{ reader.bookName }} {{ reader.chapter }}. </span>Page {{ page + 1 }} of {{ pageCount }}</span>
          <button
            class="chapter-step"
            type="button"
            aria-label="Next page"
            :disabled="!reader.loadedPassage || (page === pageCount - 1 && !reader.nextChapter)"
            @click="turnPage(1)"
          >
            →
          </button>
        </nav>
        <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -- Edge taps supplement the page buttons. -->
        <div
          ref="readingEl"
          class="reading"
          :style="{ maxWidth: `${settings.maxLineWidth}px` }"
          :role="paged ? 'region' : undefined"
          :aria-label="paged ? 'Reading page' : undefined"
          :aria-keyshortcuts="paged ? 'PageUp PageDown Space Shift+Space ArrowLeft ArrowRight ArrowUp ArrowDown' : undefined"
          :tabindex="paged ? 0 : undefined"
          @pointerdown.capture="onPagePointerDown"
          @click.capture="onPageClick"
          @keydown="onPageKey"
          @focusin="onPageFocus"
        >
          <nav
            v-if="reader.book"
            class="chapter-nav chapter-nav-top"
            aria-label="Chapter navigation above passage"
          >
            <button
              type="button"
              class="chapter-step hover-line"
              :disabled="!reader.previousChapter"
              :aria-label="reader.previousChapter ? `Previous chapter: ${previousChapterLabel}` : 'Previous chapter'"
              :title="reader.previousChapter ? previousChapterLabel : 'No previous chapter'"
              @click="goChapter(-1)"
            >
              ← <span class="chapter-step-label">{{ reader.previousChapter ? previousChapterLabel : 'Previous' }}</span>
            </button>
            <button
              type="button"
              class="chapter-step hover-line"
              :disabled="!reader.nextChapter"
              :aria-label="reader.nextChapter ? `Next chapter: ${nextChapterLabel}` : 'Next chapter'"
              :title="reader.nextChapter ? nextChapterLabel : 'No next chapter'"
              @click="goChapter(1)"
            >
              <span class="chapter-step-label">{{ reader.nextChapter ? nextChapterLabel : 'Next' }}</span> →
            </button>
          </nav>
          <div
            v-if="reader.loadingChapter || scheduledReading"
            class="loading"
          >
            Loading…
          </div>
          <p
            v-else-if="reader.error"
            class="error"
            role="alert"
          >
            {{ reader.error }}
          </p>
          <template v-else-if="reader.loadedPassage">
            <div class="eyebrow">
              {{ sectionLabels[reader.currentBook?.section ?? 'nt'] }}
            </div>
            <h1
              class="serif"
              tabindex="-1"
            >
              {{ reader.bookName }} <span class="accent">{{ reader.chapter }}</span>
            </h1>
            <div
              class="meta"
              :title="activeTranslationLabel"
            >
              {{ reader.loadedPassage.verses.length }} verses · {{ reader.moduleName }}
            </div>

            <p
              v-if="filedNote"
              class="inline-confirmation"
              role="status"
            >
              Note filed under {{ filedNote.refs[0] }}.
              <a
                href="#/journal"
                @click.prevent="openNote(filedNote.id)"
              >Open in Journal</a>
            </p>
            <p
              v-if="inlineError"
              class="error"
              role="alert"
            >
              {{ inlineError }}
            </p>

            <div
              ref="selectionRoot"
              data-passage-context
              class="verses serif"
              :class="{ 'verse-per-line': settings.verseLayout === 'verse-per-line' }"
              :style="versesStyle"
            >
              <template
                v-for="v in reader.loadedPassage.verses"
                :key="v.n"
              >
                <!-- eslint-disable-next-line vuejs-accessibility/click-events-have-key-events, vuejs-accessibility/no-static-element-interactions -- Prose gestures supplement the native verse-number and word buttons. -->
                <span
                  class="verse"
                  :class="verseClass(v.n)"
                  :data-returned="returnedVerse === v.n ? '' : undefined"
                  :data-verse="v.n"
                  :style="{ background: verseBg(v.n), '--highlight-underline': highlightPresentation(v.n)?.underline }"
                  @mousedown="onVerseMouseDown"
                  @pointerdown="onVersePointerDown(v.n, $event)"
                  @pointermove="onVersePointerMove"
                  @pointerup="onVersePointerEnd"
                  @pointercancel="onVersePointerEnd"
                  @click="onVerseClick(v.n, $event)"
                  @contextmenu="onVerseContext(v.n, $event)"
                ><!-- Keep prose selectable and avoid nesting word controls inside a verse button. -->
                  <button
                    type="button"
                    class="vnum"
                    :aria-label="`Select verse ${v.n}`"
                    :aria-pressed="reader.selectedVerses.includes(v.n)"
                    aria-keyshortcuts="Shift+F10"
                    title="Select verse; Shift+F10 opens passage actions"
                    @focus="rememberDesktopVerse($event, v.n)"
                    @click.stop="onVerseClick(v.n, $event)"
                    @keydown="onVerseKeydown(v.n, $event)"
                  >{{ v.n }}</button><span
                    v-if="monochrome && isSpoken(v.n)"
                    class="reading-badge"
                    data-selection-ignore
                  >Reading</span><span
                    v-if="highlightPresentation(v.n)?.label"
                    class="highlight-marker"
                    data-selection-ignore
                  ><span class="highlight-label">{{ highlightPresentation(v.n)?.label }}</span> {{ highlightPresentation(v.n)?.colorName }}</span><span data-selection-text><template
                    v-if="v.segments.length"
                  ><template
                    v-for="(seg, i) in v.segments"
                    :key="i"
                  ><template
                    v-if="seg.kind === 'word' && wordsTappableIn(v.n)"
                  >{{ segLead(v.segments, i) }}<button
                    type="button"
                    class="wtap"
                    :data-strongs="seg.strongs.join(' ')"
                    :aria-label="`Study ${seg.text} (${seg.strongs.join(', ')})`"
                    @click.stop="onWordClick(v.n, seg.strongs, $event)"
                  >{{ fallbackWordFragment(v.n, i) ? '' : seg.text }}<SpokenWordText
                    v-if="fallbackWordFragment(v.n, i)"
                    :fragment="fallbackWordFragment(v.n, i)!"
                  /></button></template><sup
                    v-else-if="seg.kind === 'note' && settings.showFootnotes"
                    class="noteref"
                    data-selection-ignore
                    :title="seg.text"
                  >{{ seg.label }}</sup><template
                    v-else-if="seg.kind === 'note'"
                  /><br
                    v-else-if="isLineBreak(seg)"
                  ><span
                    v-else
                    :data-strongs="seg.kind === 'word' ? seg.strongs.join(' ') : undefined"
                  >{{ fallbackWordFragment(v.n, i) ? '' : segLead(v.segments, i) + seg.text }}<SpokenWordText
                    v-if="fallbackWordFragment(v.n, i)"
                    :fragment="fallbackWordFragment(v.n, i)!"
                  /></span></template></template><template v-else>{{ fallbackWordFragment(v.n) ? '' : v.text }}<SpokenWordText
                    v-if="fallbackWordFragment(v.n)"
                    :fragment="fallbackWordFragment(v.n)!"
                  /></template></span><button
                    v-if="notesOnVerse(v.n).length"
                    class="verse-note-marker"
                    data-selection-ignore
                    :aria-label="`Show ${notesOnVerse(v.n).length} notes on verse ${v.n}`"
                    @click.stop="revealNotes(v.n)"
                  >{{ settings.simpleMode ? 'Notes' : '✎' }}</button>{{ ' ' }}</span>
                <InlineNote
                  v-for="note in expandedAt(v.n)"
                  :key="note.id"
                  ref="inlineNotes"
                  :note="note"
                  :simple="settings.simpleMode"
                />
                <div
                  v-for="note in deletedAt(v.n)"
                  :key="note.id"
                  class="inline-undo"
                  role="status"
                >
                  Deleted “{{ note.title || 'Untitled note' }}”.
                  <button
                    :disabled="notes.restoring[note.id]"
                    @click="undoNote(note.id)"
                  >
                    Undo
                  </button>
                </div>
              </template>
            </div>

            <div
              v-if="settings.showFootnotes && chapterNotes.length"
              class="notes"
            >
              <div class="notes-label">
                Notes
              </div>
              <div
                v-for="(note, i) in chapterNotes"
                :key="i"
                class="note-row"
              >
                <span class="note-key">{{ note.verse }}<span class="note-mark">{{ note.label }}</span></span>
                <span class="note-text">{{ note.text }}</span>
              </div>
            </div>
          </template>
          <button
            v-if="settings.simpleMode && plan.enabled && reader.loadedPassage"
            type="button"
            class="simple-mark-read"
            :aria-pressed="plan.isChapterRead(reader.loadedPassage.book, reader.loadedPassage.chapter)"
            @click="plan.toggleChapter(reader.loadedPassage.book, reader.loadedPassage.chapter)"
          >
            {{ plan.isChapterRead(reader.loadedPassage.book, reader.loadedPassage.chapter) ? 'Chapter read ✓ (mark unread)' : 'Mark chapter read' }}
          </button>
          <nav
            v-if="reader.book"
            class="chapter-nav chapter-nav-bottom"
            aria-label="Chapter navigation below passage"
          >
            <button
              type="button"
              class="chapter-step hover-line"
              :disabled="!reader.previousChapter"
              :aria-label="reader.previousChapter ? `Previous chapter: ${previousChapterLabel}` : 'Previous chapter'"
              :title="reader.previousChapter ? previousChapterLabel : 'No previous chapter'"
              @click="goChapter(-1)"
            >
              ← <span class="chapter-step-label">{{ reader.previousChapter ? previousChapterLabel : 'Previous' }}</span>
            </button>
            <button
              type="button"
              class="chapter-step hover-line"
              :disabled="!reader.nextChapter"
              :aria-label="reader.nextChapter ? `Next chapter: ${nextChapterLabel}` : 'Next chapter'"
              :title="reader.nextChapter ? nextChapterLabel : 'No next chapter'"
              @click="goChapter(1)"
            >
              <span class="chapter-step-label">{{ reader.nextChapter ? nextChapterLabel : 'Next' }}</span> →
            </button>
          </nav>
        </div>

        <!-- Keep the fixed overlay outside the reader's clipping scroller on mobile. -->
        <Teleport
          :to="readEl"
          :disabled="!mobileTools || !readEl"
        >
          <div
            v-if="toolsOpen && !settings.simpleMode"
            class="tools-backdrop"
            aria-hidden="true"
            @click="closeTools"
          />

          <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -- Handle Escape bubbling from passage-tool controls. -->
          <aside
            v-if="!settings.simpleMode"
            id="passage-tools"
            ref="toolsEl"
            class="rail-side"
            :class="{ open: toolsOpen }"
            aria-label="Passage tools"
            @keydown.esc.stop="closeTools"
          >
            <div class="tools-drawer-head">
              <span>Passage tools</span>
              <button
                ref="toolsCloseEl"
                class="word-card-close hover-ink"
                aria-label="Close passage tools"
                @click="closeTools"
                @focusout="rememberCloseOnResize"
              >
                ✕
              </button>
            </div>
            <div
              v-if="reader.selectedVerses.length"
              class="word-card selection-card"
              role="group"
              :aria-label="`Actions for ${selectionLabel}`"
            >
              <div class="word-card-head">
                <span class="word-card-label">Selected · {{ selectionLabel }}</span>
              </div>
              <div class="selection-actions">
                <button
                  class="selection-act hover-soft"
                  @click="menuNote"
                >
                  Note
                </button>
                <button
                  class="selection-act hover-soft"
                  :disabled="!highlightActionAvailable"
                  @click="menuHighlight"
                >
                  {{ highlightActionLabel }}
                </button>
                <button
                  class="selection-act hover-soft"
                  @click="menuCompare"
                >
                  Compare
                </button>
              </div>
            </div>

            <div
              ref="railCardsEl"
              class="rail-cards"
            >
              <div
                v-if="compareOpen"
                class="word-card"
              >
                <div class="word-card-head">
                  <span class="word-card-label">Compare · {{ reader.bookName }} {{ reader.chapter }}{{ compareFocusLabel ? `:${compareFocusLabel}` : '' }}</span>
                  <button
                    class="word-card-close hover-ink"
                    @click="closeCompare"
                  >
                    ✕
                  </button>
                </div>
                <ComparePanel
                  variant="rail"
                  :rows="compareRows"
                  :comparing="comparing"
                  :error="compareError"
                />
              </div>

              <CommentaryPanel
                v-if="commentaryOpen"
                closable
                @close="closeCommentary"
              />

              <ConnectionsPanel
                v-if="connectionsOpen"
                ref="connectionsPanel"
                @navigated="scrollToConnection"
                @close="closeConnections"
              />

              <div
                v-if="wordStudyCardOpen"
                class="word-card"
              >
                <div class="word-card-head">
                  <span class="word-card-label">Word study<template v-if="strongsKey"> · {{ strongsKey }}</template></span>
                  <button
                    class="word-card-close hover-ink"
                    @click="closeWordStudy"
                  >
                    ✕
                  </button>
                </div>
                <div
                  v-if="strongsLoading"
                  class="word-card-state"
                >
                  Looking up…
                </div>
                <p
                  v-else-if="strongsError"
                  class="word-card-error"
                  role="alert"
                >
                  {{ strongsError }}
                </p>
                <StrongsCard
                  v-else-if="strongsEntry"
                  :entry="strongsEntry"
                />
                <p
                  v-else-if="!chapterHasStrongs"
                  class="word-card-state"
                >
                  No Strong’s tags were returned for this chapter in {{ reader.moduleName }}. Try another passage or a tagged translation.
                </p>
                <p
                  v-else
                  class="word-card-state"
                >
                  Tap a highlighted word in the passage to open its Greek or Hebrew entry.
                </p>
              </div>

              <div class="hint-card">
                <div class="hint-label">
                  Reading
                </div>
                <div
                  class="hint-body"
                  :title="activeTranslationLabel"
                >
                  {{ reader.moduleName }} · {{ reader.bookName }} {{ reader.chapter }}
                </div>
              </div>

              <div
                v-if="plan.enabled"
                class="plan-card"
              >
                <div class="plan-label">
                  Reading plan · Day {{ plan.currentDay }}/{{ PLAN_DAYS }}
                </div>
                <div class="plan-today">
                  {{ plan.todayLabel }}
                </div>
                <div class="plan-track">
                  <div
                    class="plan-fill"
                    :style="{ width: plan.percent + '%' }"
                  />
                </div>
                <div class="plan-meta">
                  {{ plan.chaptersRead }}/{{ plan.totalChapters }} chapters
                  <span :class="{ ok: plan.onTrack }">· {{ plan.onTrack ? 'on track' : `${plan.behindBy} behind` }}</span>
                </div>
                <div class="plan-actions">
                  <button
                    class="plan-open"
                    :disabled="!!scheduledReading || reader.loadingChapter"
                    @click="openTodayReading"
                  >
                    Open today
                  </button>
                  <button
                    class="plan-mark"
                    :class="{ done: plan.todayComplete }"
                    @click="plan.markDayRead(plan.currentDayIndex)"
                  >
                    {{ plan.todayComplete ? 'Read ✓' : 'Mark read' }}
                  </button>
                </div>
                <div
                  v-if="scheduledError"
                  class="scheduled-error"
                >
                  <p role="alert">
                    {{ scheduledError }}
                  </p>
                  <button
                    class="plan-open"
                    @click="chooseScheduledTranslation"
                  >
                    Choose translation
                  </button>
                </div>
              </div>

              <div
                v-if="reader.highlightError"
                class="error"
                role="alert"
              >
                {{ reader.highlightError }}
              </div>
              <div class="hint-text desktop-hint">
                Select any verse to compare, highlight, or start a note.
              </div>
              <div class="hint-text mobile-hint">
                Tap a verse number to select it; long-press another number to extend. Long-press text for word and phrase actions.
              </div>
            </div>
          </aside>
        </Teleport>
      </div>
    </div>

    <Teleport
      v-if="composerHost"
      :to="composerHost"
    >
      <NoteComposer
        ref="composer"
        v-model:title="noteTitle"
        v-model:body="noteBody"
        :anchor="noteAnchor"
        :saving="noteSaving"
        :error="noteError"
        :discardable="hasNoteDraft"
        @save="saveNote"
        @discard="discardNote"
      />
    </Teleport>
    <TextSelectionActions
      ref="textActions"
      :word-study="{ key: strongsKey, entry: strongsEntry, error: strongsError, loading: strongsLoading }"
      :root="selectionRoot"
      :simple="settings.simpleMode"
      :avoid="toolsOpen ? toolsEl : null"
      @clear-word-study="clearWordStudy"
      @open="dismiss"
      @word-study="selectionWordStudy"
      @note="selectionNote"
    />
    <PassageActions
      v-if="menuOpen"
      :ref-label="selectionLabel"
      :simple="settings.simpleMode"
      :highlight-available="highlightActionAvailable"
      :highlight-label="highlightActionLabel"
      :pos="menuPos"
      :cross-references-available="true"
      connections
      cross-references-reason=""
      @word-study="menuWordStudy"
      @compare="menuCompare"
      @commentary="menuCommentary"
      @cross-refs="menuCrossReferences"
      @highlight="menuHighlight"
      @note="menuNote"
    />

    <!-- listen bar -->
    <div
      v-if="listening"
      class="listenbar"
    >
      <button
        v-if="!settings.simpleMode"
        class="seek"
        type="button"
        :disabled="!canPlayPrevious"
        aria-label="Previous verse"
        title="Previous verse"
        @click="playPrevious"
      >
        ←
      </button>
      <button
        v-if="!settings.simpleMode"
        class="play"
        :class="{ recovery: needsAudioGesture || listeningError || (preparingAudio && !audioPaused && reducedMotion) }"
        :aria-busy="preparingAudio && !audioPaused"
        :title="playbackLabel"
        :aria-label="playbackLabel"
        @click="togglePlay"
      >
        <template v-if="preparingAudio && !audioPaused && reducedMotion">
          <span
            class="listen-spinner static"
            aria-hidden="true"
          />
          <span class="listen-preparing">Pause</span>
        </template>
        <template v-else-if="preparingAudio && !audioPaused">
          <span
            class="listen-spinner"
            aria-hidden="true"
          />
          ❚❚
        </template>
        <template v-else>
          {{ needsAudioGesture ? 'Tap to start audio' : listeningError ? 'Retry' : audioPaused || listeningComplete ? '▶' : '❚❚' }}
        </template>
      </button>
      <button
        v-if="!settings.simpleMode"
        class="seek"
        type="button"
        :disabled="!canPlayNext"
        aria-label="Next verse"
        title="Next verse"
        @click="playNext"
      >
        →
      </button>
      <div class="listen-meta">
        <div
          class="listen-title"
          :title="`${reader.bookName} ${reader.chapter} · ${activeTranslationLabel}`"
        >
          {{ reader.bookName }} {{ reader.chapter }} · {{ reader.moduleName }}
        </div>
        <div
          class="listen-sub"
          :class="{ error: listeningError }"
          aria-live="polite"
        >
          {{ listeningError
            ? listeningError
            : listeningComplete
              ? (listeningChapterComplete ? 'Chapter complete' : 'Playback complete')
              : audioPaused
                ? `Paused — verse ${spokenVerse}`
                : preparingAudio
                  ? `Preparing ${listeningProvider} audio — ${preparedCount} of ${preparationTarget} verses ready`
                  : listeningNotice
                    ? listeningNotice
                    : spokenVerse
                      ? `Following along — verse ${spokenVerse} · ${listeningProvider === 'browser' ? 'browser' : listeningProvider}`
                      : 'Ready' }}
        </div>
      </div>
      <div
        class="listen-track"
        :class="{ preparing: preparingAudio }"
        role="progressbar"
        :aria-label="preparingAudio ? 'Audio preparation progress' : 'Read-aloud progress'"
        :aria-valuenow="preparingAudio ? preparationProgress : progressPct"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div
          class="listen-fill"
          :style="{ width: (preparingAudio ? preparationProgress : progressPct) + '%' }"
        />
      </div>
      <button
        class="listen-close hover-ink"
        aria-label="Close read-aloud"
        @click="stopListening"
      >
        Close
      </button>
    </div>
  </div>
</template>

<style scoped>
.read {
  --rail-width: clamp(170px, 18vw, 225px);
  --column-gap: 52px;
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.topbar {
  height: 58px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--line);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 24px;
}
.pick {
  position: relative;
}
.trans-pick {
  min-width: 0;
  max-width: min(220px, 28vw);
}
.chip {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 14px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink);
  cursor: pointer;
  max-width: 100%;
  min-width: 44px;
  min-height: 44px;
}
.chip-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chip-accent {
  color: var(--accent);
}
.chip-code {
  display: none;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}
.caret {
  color: var(--muted);
  font-size: 11px;
  flex-shrink: 0;
}
.spacer {
  flex: 1;
}
.ghost {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
  padding: 8px 10px;
}
.text-size-control {
  position: relative;
  flex: 0 0 44px;
  width: 44px;
}
.text-size-button {
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
  font: 500 18px var(--font-scripture);
  cursor: pointer;
}
.text-size-popover {
  position: absolute;
  z-index: 40;
  top: 100%;
  right: 0;
  width: 168px;
  padding: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--card);
  color: var(--ink);
  box-shadow: 0 12px 32px rgba(30, 22, 10, 0.12);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.text-size-step {
  min-width: 44px;
  min-height: 44px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: none;
  color: var(--ink);
  font-size: 18px;
  cursor: pointer;
}
.listen {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--accent);
  color: var(--on-accent);
  border: none;
  border-radius: 8px;
  padding: 9px 16px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.listen.disabled,
.listen:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.tools-toggle {
  display: none;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 9px 12px;
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.panel {
  position: absolute;
  top: 44px;
  left: 0;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(30, 22, 10, 0.12);
  z-index: 40;
}
.trans-panel {
  width: min(330px, calc(100vw - 32px));
  padding: 6px;
}
.trans-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  background: none;
  border: none;
  border-radius: 7px;
  padding: 9px 10px;
  cursor: pointer;
  text-align: left;
  min-width: 44px;
  min-height: 44px;
}
.trans-mark {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex-shrink: 0;
  margin-top: 6px;
}
/* The current translation is marked by a check and bolder name, not only the dot's fill. */
.trans-item[aria-current='true'] .trans-mark {
  width: auto;
  height: auto;
  margin-top: 0;
  border-radius: 0;
  background: transparent !important;
  color: var(--ink);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.4;
}
.trans-item[aria-current='true'] .trans-mark::before {
  content: '\2713';
}
.trans-item[aria-current='true'] .trans-name {
  color: var(--ink);
  font-weight: 600;
}
.trans-tag {
  font-size: 13px;
  font-weight: 700;
  color: var(--ink);
  min-width: 48px;
  max-width: 100px;
  flex: 0 1 100px;
  overflow-wrap: anywhere;
}
.trans-name {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--muted);
  white-space: normal;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.trans-foot {
  border-top: 1px solid var(--line);
  margin: 6px 4px 2px;
  padding: 8px 6px 4px;
}
.link {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--accent);
  padding: 0;
}
.book-panel {
  width: 460px;
}
.book-cols {
  display: flex;
  height: 340px;
}
.book-list {
  width: 220px;
  overflow-y: auto;
  border-right: 1px solid var(--line);
  padding: 6px;
}
.book-group-label {
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted);
  padding: 10px 8px 4px;
}
.book-item {
  display: block;
  width: 100%;
  text-align: left;
  background: none;
  border: none;
  border-radius: 6px;
  padding: 7px 8px;
  font-size: 13px;
  color: var(--ink);
  cursor: pointer;
}
.book-item.active {
  color: var(--accent);
  font-weight: 700;
}
.chapter-grid {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 4px;
  align-content: start;
}
.chapter-cell {
  aspect-ratio: 1;
  background: none;
  border: 1px solid var(--line);
  border-radius: 6px;
  font-size: 12.5px;
  color: var(--ink);
  cursor: pointer;
}
.chapter-cell:not(.active):hover {
  background: var(--soft);
}
.chapter-cell.active {
  background: var(--accent);
  color: var(--on-accent);
  border-color: var(--accent);
}
.body {
  flex: 1;
  overflow-y: auto;
}
.reader-return {
  flex: none;
  padding: 4px 16px;
  text-align: center;
}
.reader-return-controls {
  display: inline-flex;
  max-width: 100%;
  gap: 4px;
}
.reader-return-controls button {
  min-width: 44px;
  min-height: 44px;
  padding: 4px 12px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--card);
  color: var(--ink);
  font: 600 1rem var(--font-ui);
  cursor: pointer;
}
.reader-return-controls button[aria-disabled="true"] {
  cursor: wait;
}
.reader-return-controls button + button {
  font-size: 1.25rem;
}
.verse[data-returned] {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.cols {
  display: flex;
  justify-content: center;
  gap: var(--column-gap);
  padding: 60px 40px 120px;
}
.reading {
  min-width: 0;
}
.chapter-nav {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
.chapter-nav-top {
  margin-bottom: 28px;
}
.chapter-nav-bottom {
  margin-top: 44px;
  padding-top: 20px;
  border-top: 1px solid var(--line);
}
.chapter-step {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 48%;
  min-height: 40px;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  cursor: pointer;
}
.chapter-step-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chapter-step:disabled {
  cursor: default;
  opacity: 0.35;
}
.eyebrow {
  font-size: 11px;
  letter-spacing: 0.28em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 10px;
}
h1 {
  font-weight: 500;
  font-size: 46px;
  margin: 0 0 8px;
}
.accent {
  color: var(--accent);
}
.meta {
  font-size: 12.5px;
  color: var(--muted);
  margin-bottom: 34px;
  overflow-wrap: anywhere;
}
.verses {
  text-wrap: pretty;
  /* Dyslexia-friendly: ragged-right, never justified, regardless of theme or typography. */
  text-align: left;
}
.verse-per-line > .verse {
  display: block;
}
.verse {
  cursor: text;
  border-radius: 3px;
  padding: 1px 3px;
  transition: background 0.15s;
}
.vnum {
  position: relative;
  border: 0;
  background: transparent;
  padding: 0 5px;
  vertical-align: super;
  cursor: pointer;
  font-size: 0.7em;
  line-height: 1;
  color: var(--accent);
  font-weight: 600;
  margin-right: 4px;
  font-family: var(--font-ui);
}
/* Small inline reader controls keep their visual size but get a centred 44x44 hit
   area that overflows the element without affecting line height or wrapping. */
.vnum::before,
.noteref::before,
.verse-note-marker::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 100%;
  min-width: 44px;
  height: 100%;
  min-height: 44px;
  transform: translate(-50%, -50%);
}
/* Non-colour state markers (#256); they stack when states overlap on one verse. */
.verse.is-highlighted {
  text-decoration: underline;
  text-decoration-thickness: 3px;
  text-decoration-color: color-mix(in oklab, var(--gold) 70%, var(--ink));
  text-underline-offset: 4px;
  text-decoration-skip-ink: none;
}
.verse.is-selected {
  outline: 1.5px dashed var(--ink);
  outline-offset: 1px;
}
.verse.is-selected .vnum {
  font-weight: 800;
  box-shadow: inset 0 0 0 1.5px currentColor;
  border-radius: 3px;
}
.verse.is-reading {
  box-shadow: inset 4px 0 0 var(--ink);
  padding-left: 7px;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
.verse.is-reading .vnum {
  background: var(--ink);
  color: var(--paper);
  font-weight: 800;
  border-radius: 3px;
}
.noteref {
  position: relative;
  font-size: 0.62em;
  color: var(--gold);
  font-weight: 700;
  padding-left: 1px;
  cursor: help;
  font-family: var(--font-ui);
}
/* Keep small verse controls and footnote marks legible through the existing
   70% opacity on unselected verses, without changing their hue or prose dimming. */
.verse.dimmed .vnum { color: hsl(from var(--accent) h s min(l, 19)); }
.verse.dimmed .noteref { color: hsl(from var(--gold) h s min(l, 15.5)); }
.verse.dimmed.tinted .noteref { color: hsl(from var(--gold) h s min(l, 12)); }
.ink-theme .verse.tinted .vnum { color: hsl(from var(--accent) h s max(l, 69)); }
.ink-theme .verse.dimmed .vnum { color: hsl(from var(--accent) h s max(l, 80)); }
.ink-theme .verse.dimmed.tinted .vnum { color: hsl(from var(--accent) h s max(l, 83)); }
.ink-theme .verse.dimmed .noteref { color: var(--gold); }
.ink-theme .verse.dimmed.tinted .noteref { color: hsl(from var(--gold) h s max(l, 74)); }
.wtap {
  user-select: text;
  -webkit-user-select: text;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: inherit;
  cursor: pointer;
  border-radius: 3px;
  transition: background 0.12s;
}
.wtap:hover {
  background: color-mix(in oklab, var(--accent) 12%, transparent);
}
.notes {
  margin-top: 40px;
  padding-top: 20px;
  border-top: 1px solid var(--line);
  font-family: var(--font-ui);
}
.notes-label {
  font-size: 11px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 14px;
}
.note-row {
  display: flex;
  gap: 10px;
  margin-bottom: 10px;
  font-size: 13px;
  line-height: 1.55;
}
.note-key {
  flex-shrink: 0;
  min-width: 36px;
  color: var(--accent);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.note-mark {
  color: var(--gold);
  margin-left: 1px;
}
.note-text {
  font-size: 1rem;
  color: var(--muted);
}
.rail-side {
  width: var(--rail-width);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.rail-cards {
  display: contents;
}
.tools-drawer-head,
.tools-backdrop,
.mobile-hint {
  display: none;
}
.word-card {
  background: var(--card);
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  border-radius: 8px;
  padding: 12px 14px;
}
.word-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.word-card-label {
  font-size: 1rem;
  letter-spacing: 0.1em;
  color: var(--muted);
}
.word-card-close {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 12px;
  color: var(--muted);
  padding: 0 2px;
}
.word-card-state {
  font-size: 1rem;
  line-height: 1.5;
  color: var(--muted);
}
.word-card-error {
  font-size: 13px;
  line-height: 1.5;
  color: var(--accent);
  margin: 0;
}
.selection-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.selection-act {
  background: none;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
  cursor: pointer;
  font-family: inherit;
}
.selection-act:disabled {
  cursor: not-allowed;
  opacity: 0.42;
}
@media (max-width: 768px) {
  .selection-act {
    min-height: 44px;
  }
}
.verse-note-marker { position: relative; border: 0; background: transparent; color: var(--muted); font: 13px var(--member-font, sans-serif); cursor: pointer; padding: 3px 5px; vertical-align: super; }
.verse-note-marker:focus-visible { outline: 2px solid var(--accent); }
.inline-confirmation, .inline-undo { font: 13px/1.5 var(--font-ui); color: var(--muted); }
.inline-confirmation a, .inline-undo button { color: var(--accent); }
.hint-card {
  background: var(--card);
  border: 1px solid var(--line);
  border-left: 3px solid var(--gold);
  border-radius: 8px;
  padding: 12px 14px;
}
.hint-label {
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 6px;
}
.hint-body {
  font-size: 13px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.plan-card {
  background: var(--card);
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  border-radius: 8px;
  padding: 12px 14px;
}
.plan-label {
  font-size: 10.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 6px;
}
.plan-today {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  margin-bottom: 10px;
}
.plan-track {
  height: 4px;
  background: var(--soft);
  border-radius: 2px;
  overflow: hidden;
}
.plan-fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.3s;
}
.plan-meta {
  font-size: 11px;
  color: var(--muted);
  margin: 6px 0 10px;
}
.plan-meta .ok {
  color: var(--gold);
}
.plan-actions {
  display: flex;
  gap: 6px;
}
.plan-open {
  flex: 1;
  background: var(--accent);
  color: var(--on-accent);
  border: none;
  border-radius: 6px;
  padding: 7px 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.plan-mark {
  flex: 1;
  background: none;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 7px 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
  cursor: pointer;
}
.plan-mark.done {
  color: var(--gold);
  border-color: var(--gold);
}
.scheduled-error {
  margin-top: 10px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ink);
  overflow-wrap: anywhere;
}
.scheduled-error p { margin: 0 0 8px; }
.plan-open:disabled { opacity: 0.5; cursor: not-allowed; }
.hint-text {
  font-size: 1rem;
  color: var(--muted);
  line-height: 1.6;
  padding: 0 4px;
}
.loading,
.error {
  font-size: 14px;
  color: var(--muted);
}
.error {
  color: var(--accent);
}
.listenbar {
  flex-shrink: 0;
  border-top: 1px solid var(--line);
  background: var(--card);
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 24px;
}
.play {
  min-width: 44px;
  width: 44px;
  height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 0;
  border-radius: 50%;
  background: var(--accent);
  color: var(--on-accent);
  border: none;
  cursor: pointer;
  font-size: 13px;
  flex-shrink: 0;
}
.play.recovery {
  width: auto;
  padding: 0 12px;
  border-radius: 999px;
}
.listen-spinner {
  display: inline-block;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: listen-spin 0.8s linear infinite;
}
@keyframes listen-spin {
  to { transform: rotate(360deg); }
}
.listen-spinner.static {
  border-style: dotted;
  border-right-color: currentColor;
  vertical-align: middle;
  animation: none;
}
.listen-preparing { margin-left: 6px; vertical-align: middle; }
.seek {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 1px solid var(--line);
  background: var(--soft);
  color: var(--ink);
  cursor: pointer;
  flex-shrink: 0;
}
.seek:disabled {
  cursor: default;
  opacity: 0.35;
}
.listen-meta {
  min-width: 0;
}
.listen-title {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.listen-sub {
  font-size: 11.5px;
  color: var(--muted);
}
.listen-sub.error {
  color: var(--accent);
}
.listen-track {
  flex: 1;
  height: 4px;
  background: var(--soft);
  border-radius: 2px;
  overflow: hidden;
}
.listen-fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.3s;
}
.listen-close {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  flex-shrink: 0;
}
.empty-screen {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}
.empty-card {
  text-align: center;
  max-width: 340px;
}
.empty-mark {
  width: 14px;
  height: 14px;
  background: var(--accent);
  transform: rotate(45deg);
  margin: 0 auto 20px;
}
.empty-card h2 {
  font-size: 26px;
  font-weight: 500;
  margin: 0 0 8px;
}
.empty-card p {
  font-size: 14px;
  color: var(--muted);
  margin: 0 0 20px;
}
.empty-btn {
  background: var(--accent);
  color: var(--on-accent);
  border: none;
  border-radius: 8px;
  padding: 10px 18px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

@media (width > 768px) {
  .read:not(.simple-read) .reader-return {
    padding-inline-end: calc(16px + var(--rail-width) + var(--column-gap));
  }
  .read:not(.simple-read):has(.paged.body) .reader-return {
    --column-gap: clamp(16px, 3vw, 52px);
  }
  .body {
    container-type: size;
  }
  /* Keep the rail's sticky bounds flush with the end of the passage column. */
  .cols {
    padding-bottom: 0;
  }
  .reading {
    padding-bottom: 120px;
  }
  .rail-side {
    position: sticky;
    top: 14px;
    align-self: flex-start;
    margin-top: min(196px, 25cqh);
    max-height: calc(100cqh - 28px);
  }
  .selection-card {
    flex-shrink: 0;
  }
  .rail-cards {
    display: flex;
    flex-direction: column;
    gap: 14px;
    overflow-y: auto;
  }
  .rail-cards > * {
    flex-shrink: 0;
  }
}

@media (max-width: 768px) {
  .topbar {
    height: auto;
    min-height: 104px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 44px auto auto;
    gap: 8px;
    padding: 10px 12px;
  }
  .topbar > .pick:first-child {
    grid-column: 1 / 3;
    min-width: 0;
  }
  .topbar > .pick:first-child .chip {
    width: 100%;
  }
  .trans-pick {
    grid-column: 3 / 5;
    justify-self: end;
    width: max-content;
    max-width: min(220px, 45vw);
  }
  .trans-pick .chip {
    width: 100%;
    justify-content: center;
  }
  .topbar .spacer {
    display: none;
  }
  .ghost {
    grid-column: 1;
    min-height: 44px;
    padding: 8px 2px;
    text-align: left;
  }
  .text-size-control {
    grid-column: 2;
  }
  .text-size-popover {
    right: auto;
    left: 50%;
    transform: translateX(-50%);
  }
  .tools-toggle {
    display: block;
    grid-column: 3;
    min-height: 44px;
  }
  .listen {
    grid-column: 4;
    min-height: 44px;
    justify-content: center;
    padding: 8px 12px;
  }
  .panel {
    position: fixed;
    z-index: 70;
    top: 124px;
    right: 8px;
    bottom: calc(66px + env(safe-area-inset-bottom));
    left: 8px;
    width: auto;
    max-height: none;
  }
  .trans-panel {
    overflow-y: auto;
    padding: 8px;
  }
  .book-cols {
    height: 100%;
    min-height: 0;
  }
  .book-list {
    width: 52%;
  }
  .book-item,
  .trans-item {
    min-height: 44px;
  }
  .chapter-grid {
    grid-template-columns: repeat(4, minmax(34px, 1fr));
  }
  .body {
    min-height: 0;
  }
  .cols {
    display: block;
    padding: 34px 16px 96px;
  }
  .reading {
    width: 100%;
    margin: 0 auto;
  }
  h1 {
    font-size: 38px;
  }
  .meta {
    margin-bottom: 26px;
  }
  .chapter-step {
    min-height: 44px;
  }
  .verse {
    padding: 3px 2px;
  }
  .vnum {
    touch-action: pan-y;
    -webkit-touch-callout: none;
  }
  .tools-backdrop {
    display: block;
    position: fixed;
    z-index: 54;
    inset: 0 0 calc(58px + env(safe-area-inset-bottom));
    width: 100%;
    border: 0;
    padding: 0;
    background: color-mix(in oklab, var(--ink) 28%, transparent);
    cursor: pointer;
  }
  .rail-side {
    display: none;
    position: fixed;
    z-index: 55;
    right: 8px;
    bottom: calc(58px + env(safe-area-inset-bottom));
    left: 8px;
    width: auto;
    max-height: min(74dvh, 680px);
    overflow-y: auto;
    padding: 0 14px 18px;
    background: var(--paper);
    border: 1px solid var(--line);
    border-bottom: 0;
    border-radius: 16px 16px 0 0;
    box-shadow: 0 -18px 44px rgba(30, 22, 10, 0.2);
  }
  .rail-side.open {
    display: flex;
  }
  .tools-drawer-head {
    position: sticky;
    z-index: 1;
    top: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 -14px;
    padding: 14px;
    border-bottom: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
  .tools-drawer-head .word-card-close {
    width: 44px;
    height: 44px;
    margin: -10px;
  }
  .desktop-hint {
    display: none;
  }
  .mobile-hint {
    display: block;
  }
  .listenbar {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 8px 12px;
    padding: 10px 12px;
  }
  .play {
    width: 44px;
    height: 44px;
  }
  .listen-track {
    grid-column: 2 / 4;
  }
  .listen-close {
    min-height: 44px;
  }
  .empty-screen {
    padding: 24px 16px;
  }
}

/* Keep two rows and give the expanded translation label room to fit. */
@media (600px <= width < 700px) {
  .trans-pick {
    max-width: 45vw;
  }
}

@media (min-width: 700px) and (max-width: 768px) {
  .topbar {
    min-height: 58px;
    grid-template-columns: minmax(110px, auto) minmax(0, max-content) minmax(0, 1fr) auto 44px auto auto;
  }
  .topbar > .pick:first-child {
    grid-column: 1;
  }
  .trans-pick {
    grid-column: 2;
    justify-self: stretch;
    width: auto;
  }
  .ghost {
    grid-column: 4;
    text-align: center;
  }
  .text-size-control {
    grid-column: 5;
  }
  .text-size-popover {
    right: 0;
    left: auto;
    transform: none;
  }
  .tools-toggle {
    grid-column: 6;
  }
  .listen {
    grid-column: 7;
  }
  .panel {
    top: 66px;
  }
}

@media (max-width: 360px) {
  .topbar {
    gap: 6px;
  }
  .chip,
  .listen,
  .tools-toggle {
    padding-right: 10px;
    padding-left: 10px;
  }
  .cols {
    padding-right: 13px;
    padding-left: 13px;
  }
}

@media (max-width: 479.98px) {
  .trans-pick {
    max-width: none;
  }
  .chip-code {
    display: block;
    flex-shrink: 0;
  }
  .chip-full-name {
    display: none;
  }
}

@media (max-width: 480px) {
  .book-list {
    width: 45%;
  }
  .chapter-grid {
    grid-template-columns: repeat(3, minmax(44px, 1fr));
    padding: 8px;
  }
}

.paged.body {
  min-height: 0;
  overflow: clip;
}
.paged .cols {
  box-sizing: border-box;
  height: 100%;
  padding: 12px clamp(12px, 3vw, 40px);
  display: grid;
  grid-template-areas: "pager tools" "passage tools";
  grid-template-columns: minmax(0, var(--reading-width)) auto;
  grid-template-rows: auto minmax(0, 1fr);
  gap: 8px clamp(16px, 3vw, 52px);
  justify-content: center;
}
.paged .rail-side {
  grid-area: tools;
}
.page-navigation {
  grid-area: pager;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--ink);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
.page-navigation .sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.page-navigation .chapter-step {
  justify-content: center;
  width: 44px;
  min-height: 44px;
}
.paged .reading {
  grid-area: passage;
  min-height: 0;
  height: 100%;
  padding-bottom: 0;
  overflow: hidden;
  scroll-behavior: auto;
  columns: 1;
  column-gap: 24px;
  column-fill: auto;
  overflow-wrap: anywhere;
}
.paged .reading::after {
  display: block;
  content: '';
}
.paged .verse {
  transition: none;
}
.paged .chapter-nav,
.paged .reading :deep(.note-composer) {
  break-inside: avoid;
}
@media (max-width: 768px) {
  .paged .cols {
    grid-template-areas: "pager" "passage";
    grid-template-columns: minmax(0, var(--reading-width));
  }
  .paged .rail-side {
    grid-area: auto;
  }
}

/* The standard reader is unchanged. In Simple mode keep only reading controls,
   give them room to wrap, and let the same passage remain visible during audio. */
.simple-add-note, .simple-mark-read {
  min-height: 44px; min-width: 44px; padding: 8px 12px; border: 1px solid var(--line);
  border-radius: 8px; background: var(--card); color: var(--ink); font: 600 16px var(--font-ui); cursor: pointer;
}
.simple-add-note:disabled { opacity: .6; cursor: default; }
.simple-mark-read { display: block; margin: 12px 0; }
.simple-read .topbar { height: auto; min-height: 64px; flex-wrap: wrap; gap: 8px; padding: 8px 12px; }
.simple-read .chip, .simple-read .chapter-step, .simple-read .book-item,
.simple-read .chapter-cell, .simple-read .trans-item { min-height: 44px; min-width: 44px; font-size: 16px; }
.simple-read .chapter-cell[aria-current="true"] { outline: 2px solid var(--ink); outline-offset: -4px; font-weight: bold; }
.simple-read .text-size-control { flex: 0 0 auto; width: auto; }
.simple-read .text-size-button { width: auto; min-width: 44px; padding: 0 8px; font: 600 16px var(--font-ui); }
.simple-read .chip-label { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.simple-read .chip-code { display: none; }
.simple-read .chip-full-name { display: block; }
.simple-read .text-size-popover { width: 246px; }
.simple-read .text-size-step { font-size: 15px; padding: 6px; }
.simple-read :deep(.note-composer button), .simple-read :deep(.inline-note button),
.simple-read :deep(.inline-note a), .simple-read .inline-undo button,
.simple-read :deep(.note-composer input), .simple-read :deep(.inline-note input),
.simple-empty .empty-btn { min-height: 44px; min-width: 44px; }
.simple-read :deep(.inline-note a) { display: inline-flex; align-items: center; }
.simple-read .chapter-step-label { white-space: normal; overflow: visible; }
.simple-read .chapter-grid { grid-template-columns: repeat(auto-fit, minmax(44px, 1fr)); }
.simple-read .verse-note-marker { width: auto; height: auto; padding: 0 4px; }
.simple-read .listenbar { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 12px; }
.simple-read .listen-meta { flex: 1; }
.simple-read .listen-track { flex: 1 0 100%; order: 1; }
.simple-read .listen-close { min-height: 44px; min-width: 44px; font-size: 16px; }
@media (max-width: 768px) {
  .simple-read .topbar { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .simple-read .topbar > .pick:first-child, .simple-read .trans-pick,
  .simple-read .text-size-control { grid-column: auto; width: 100%; max-width: none; }
  .simple-read .text-size-control { grid-column: auto; }
  .simple-read .text-size-button { width: 100%; border: 1px solid var(--line); border-radius: 8px; }
  .simple-read .panel { top: auto; bottom: calc(80px + env(safe-area-inset-bottom)); max-height: 60dvh; }
  .simple-read .book-cols { height: 52dvh; }
  .simple-read .text-size-popover { left: 0; transform: none; }
  .simple-read .chapter-step { padding: 8px; }
  .simple-read .listen-title { white-space: normal; }
}
</style>
