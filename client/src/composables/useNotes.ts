import { computed, onScopeDispose, ref, watch } from 'vue'
import { useReader } from '../stores/reader'
import { useNotes as useNotesStore } from '../stores/notes'
import { useUi } from '../stores/ui'
import { passageRefMatchesSelection } from '../utils/passageRef'
import type { Note } from '../services/api'

// Note-taking capability shared by Read and Study: a quick-capture composer anchored to the
// current passage (verse, range, or chapter) plus the list of notes on that passage. Extracted
// so both surfaces build the capability once rather than keeping divergent copies.
export function useNotes() {
  const reader = useReader()
  const notes = useNotesStore()
  const ui = useUi()

  const title = ref('')
  const body = ref('')
  const bodyEl = ref<HTMLTextAreaElement | null>(null)
  const saved = ref(false)
  const savedNote = ref<Note | null>(null)
  const error = ref<string | null>(null)
  const saving = ref(false)
  const selectedAnchor = ref<string | null>(null)
  const anchor = computed(() => selectedAnchor.value ?? reader.currentRef)
  // True when the anchor was pinned only because a draft began, not by an explicit gesture.
  let draftPinned = false
  // A draft belongs to the passage it was begun on: pin the live reference when typing starts so a
  // later selection change cannot re-file it, and release that pin once the draft is emptied so a
  // fresh draft follows the current selection again.
  watch(
    () => Boolean(body.value.trim() || title.value.trim()),
    (hasDraft) => {
      if (hasDraft && selectedAnchor.value === null) {
        selectedAnchor.value = reader.currentRef
        draftPinned = true
      } else if (!hasDraft && draftPinned) {
        selectedAnchor.value = null
        draftPinned = false
      }
    },
    { flush: 'sync' }
  )
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(savedTimer))

  // Notes anchored to the current passage: any selected verse (range-aware) or, when nothing
  // is selected, every note in the current chapter.
  const passageNotes = computed(() => {
    const selected = reader.selectedVerses
    return notes.list.filter((n) =>
      n.refs.some((ref) =>
        passageRefMatchesSelection(ref, {
          book: reader.bookName,
          chapter: reader.chapter,
          verses: selected
        })
      )
    )
  })

  async function save() {
    const text = body.value.trim()
    if (!text || saving.value) return
    const originalTitle = title.value
    const originalBody = body.value
    const originalAnchor = anchor.value
    error.value = null
    saved.value = false
    clearTimeout(savedTimer)
    saving.value = true
    try {
      const created = await notes.create({
        title: originalTitle.trim() || originalAnchor,
        body: text,
        refs: [originalAnchor]
      })
      if (!created) return
      savedNote.value = created
      if (title.value === originalTitle) title.value = ''
      if (body.value === originalBody) body.value = ''
      if (!body.value && !title.value && selectedAnchor.value === originalAnchor) {
        selectedAnchor.value = null
        draftPinned = false
      }
      saved.value = true
      savedTimer = setTimeout(() => (saved.value = false), 1800)
    } catch (cause) {
      error.value = `Could not create note: ${(cause as Error).message}`
    } finally {
      saving.value = false
    }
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
    draftPinned = false
    error.value = null
    return true
  }

  function relDate(ts: number): string {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }

  return { title, body, bodyEl, saved, savedNote, error, saving, anchor, anchorPassage, anchorSelection, passageNotes, save, openNote, focusComposer, relDate }
}
