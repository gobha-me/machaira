import { computed, onScopeDispose, ref, watch } from 'vue'
import { useReader } from '../stores/reader'
import { useNotes as useNotesStore, type PassageNoteDraft, type PassageNoteSurface } from '../stores/notes'
import { useUi } from '../stores/ui'
import { parsePassageRef } from '../utils/passageRef'
import { inlineNoteVerses, noteMatchesSelection } from '../utils/inlineNotes'
import { api, type Note } from '../services/api'
import type { ChapterVerseMapping } from '@machaira/scripture'

// Note-taking capability shared by Read and Study: a quick-capture composer anchored to the
// current passage (verse, range, or chapter) plus the list of notes on that passage. Extracted
// so both surfaces build the capability once rather than keeping divergent copies.
export function useNotes({ surface = 'study', retainAnchorWhileEmpty = false }: { surface?: PassageNoteSurface; retainAnchorWhileEmpty?: boolean } = {}) {
  const reader = useReader()
  const notes = useNotesStore()
  const ui = useUi()

  const draft = computed(() => notes.passageDrafts[surface])
  function field<K extends keyof PassageNoteDraft>(key: K) {
    return computed({
      get: () => draft.value[key],
      set: (value: PassageNoteDraft[K]) => { draft.value[key] = value }
    })
  }
  const title = field('title')
  const body = field('body')
  const bodyEl = ref<HTMLTextAreaElement | null>(null)
  const saved = ref(false)
  const savedNote = ref<Note | null>(null)
  const error = field('error')
  const saving = field('saving')
  const selectedAnchor = field('anchor')
  const anchor = computed(() => selectedAnchor.value ?? reader.currentRef)
  const hasDraft = computed(() => Boolean(body.value.trim() || title.value.trim()))
  // Pin the current passage on first input unless an action already anchored the composer.
  // Read uses the anchor to position its inline composer even while the fields are empty.
  watch(
    hasDraft,
    (hasDraft) => {
      if (!hasDraft) {
        if (!retainAnchorWhileEmpty) selectedAnchor.value = null
      } else if (selectedAnchor.value === null) {
        selectedAnchor.value = reader.currentRef
      }
    },
    { flush: 'sync' }
  )
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(savedTimer))
  // A create acknowledgement may arrive after this surface remounts. Listen to
  // the shared slot, but keep the temporary confirmation local to the view.
  watch(() => draft.value.lastCreated, created => {
    clearTimeout(savedTimer)
    savedNote.value = created
    saved.value = !!created
    if (created) savedTimer = setTimeout(() => (saved.value = false), 1800)
  })

  const passage = computed(() => {
    const loaded = reader.loadedPassage
    return loaded && { module: loaded.module, book: loaded.book, chapter: loaded.chapter, verses: loaded.verses.map(verse => verse.n) }
  })
  // The mapping depends on the chapter and the set of recorded source modules,
  // not on note count, title/body edits, or the selected verse.
  const mappingRequest = computed(() => {
    const current = passage.value
    if (!current) return null
    const modules = new Set<string>()
    for (const note of [...notes.list, ...notes.deleted]) {
      for (const ref of note.refs) {
        const name = parsePassageRef(ref)?.moduleName
        if (name && name !== current.module && name !== '.' && name !== '..' && /^[A-Za-z0-9_.-]{1,80}$/.test(name)) modules.add(name)
      }
    }
    if (!modules.size) return null
    return { module: current.module, book: current.book, chapter: current.chapter, modules: [...modules].sort() }
  })
  const mappingKey = computed(() => mappingRequest.value ? JSON.stringify([notes.userId, reader.installedBibles.map(module => module.name).sort(), mappingRequest.value]) : null)
  const mapped = ref<{ key: string; mappings: ChapterVerseMapping[] } | null>(null)
  watch(mappingKey, async (key, _oldKey, onCleanup) => {
    mapped.value = null
    const request = mappingRequest.value
    if (!key || !request) return
    let current = true
    onCleanup(() => { current = false })
    try {
      // Bound each batch by the API's limit, independent of the number of notes.
      const mappings: ChapterVerseMapping[] = []
      for (let i = 0; i < request.modules.length; i += 128) {
        const batch = await api.verseMappings(request.module, request.book, request.chapter, request.modules.slice(i, i + 128))
        if (!current) return
        mappings.push(...batch)
      }
      if (current) mapped.value = { key, mappings }
    } catch {
      // An unavailable mapping must never guess at another translation's coordinates.
      // Same-module and legacy notes still work offline, and all notes remain in Journal.
    }
  }, { immediate: true })
  const mappings = computed(() => mapped.value?.key === mappingKey.value ? mapped.value?.mappings ?? [] : [])
  function noteVerses(note: Pick<Note, 'refs'>): number[] {
    return passage.value ? inlineNoteVerses(note.refs, passage.value, mappings.value) : []
  }
  const passageNotes = computed(() => {
    const current = passage.value
    return current ? notes.list.filter(note => noteMatchesSelection(note.refs, current, reader.selectedVerses, mappings.value)) : []
  })

  async function save() {
    // Capture this account's slot rather than dereferencing the current slot
    // after await. Reset replaces the slots, so a late response cannot alter
    // another member's draft. The notes store also guards its create response.
    const current = draft.value
    const text = current.body.trim()
    if (!text || current.saving) return
    const originalTitle = current.title
    const originalBody = current.body
    const originalAnchor = anchor.value
    current.error = null
    saved.value = false
    clearTimeout(savedTimer)
    current.saving = true
    try {
      const created = await notes.create({
        title: originalTitle.trim() || originalAnchor,
        body: text,
        refs: [originalAnchor]
      })
      if (!created) return
      if (current.anchor === originalAnchor) {
        if (current.title === originalTitle) current.title = ''
        if (current.body === originalBody) current.body = ''
        if (!current.body && !current.title) current.anchor = null
      }
      current.lastCreated = created
    } catch (cause) {
      current.error = `Could not create note: ${(cause as Error).message}`
    } finally {
      current.saving = false
    }
  }

  function discard() {
    if (saving.value) return
    title.value = ''
    body.value = ''
    selectedAnchor.value = null
    error.value = null
    draft.value.lastCreated = null
  }

  function openNote(id: string) {
    notes.select(id)
    ui.go('journal')
  }

  function focusComposer() {
    if (!bodyEl.value) return
    // A selection quote may have been added in this click, before v-model updates.
    bodyEl.value.value = body.value
    bodyEl.value.focus()
    bodyEl.value.setSelectionRange(body.value.length, body.value.length)
  }

  function anchorSelection(reference: string, quote: string): void {
    if (!reference.trim() || !quote.trim()) return
    if (!anchorPassage(reference)) return
    // The existing note contract stores verse ranges; a quote preserves the selected
    // word/phrase boundaries without introducing a second reference storage format.
    if (!body.value.trim()) body.value = `> ${quote.trim().replace(/\n/g, '\n> ')}\n\n`
  }

  function anchorPassage(reference: string): boolean {
    // Do not silently attach an existing draft to a different passage.
    if ((body.value.trim() || title.value.trim()) && anchor.value !== reference) {
      error.value = 'Save the current note before starting a note on another selection.'
      return false
    }
    selectedAnchor.value = reference
    error.value = null
    return true
  }

  function relDate(ts: number): string {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }

  return { title, body, bodyEl, saved, savedNote, error, saving, hasDraft, discard, anchor, anchorPassage, anchorSelection, passageNotes, noteVerses, save, openNote, focusComposer, relDate }
}
