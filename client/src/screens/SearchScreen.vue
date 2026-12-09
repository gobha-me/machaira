<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { isDeuterocanonicalBook } from '@machaira/scripture'
import { useRoute } from 'vue-router'
import { useReader } from '../stores/reader'
import { useLibrary } from '../stores/library'
import { useUi } from '../stores/ui'
import { useNotes } from '../stores/notes'
import { useSemanticIndex } from '../stores/semanticIndex'
import { api, ApiError, type Note, type SearchHit, type SearchScope } from '../services/api'
import VoiceInputButton from '../components/VoiceInputButton.vue'

const reader = useReader()
const lib = useLibrary()
const ui = useUi()
const notes = useNotes()
const semantic = useSemanticIndex()
const route = useRoute()

const SCOPES = ['Everything', 'Scripture', 'Apocrypha', 'Ancient writings', 'Notes & journal'] as const
type Scope = (typeof SCOPES)[number]
type SearchMode = 'exact' | 'meaning'

const q = ref('')
const scope = ref<Scope>('Everything')
const mode = ref<SearchMode>('exact')
const searched = ref(false)
const loading = ref(false)
const retrying = ref(false)
const hits = ref<SearchHit[]>([])
const submittedQuery = ref('')
const error = ref<string | null>(null)
const relatedFallback = ref<string | null>(null)
let generation = 0
const removedSources = new Set<string>()
let cancelBackoff: (() => void) | undefined

function invalidate(): void {
  generation += 1
  removedSources.clear()
  cancelBackoff?.()
  loading.value = false
  retrying.value = false
  hits.value = []
  submittedQuery.value = ''
  error.value = null
  relatedFallback.value = null
}

watch(q, () => {
  invalidate()
  searched.value = false
}, { flush: 'sync' })
watch([scope, mode], invalidate, { flush: 'sync' })
watch(() => notes.userId, () => {
  invalidate()
  searched.value = false
}, { flush: 'sync' })
onUnmounted(invalidate)
// Keep the query, results, and any pending search available across navigation for Back.
let wasDeactivated = false
onDeactivated(() => {
  wasDeactivated = true
})
onActivated(() => {
  if (wasDeactivated) void semantic.load().catch(() => undefined)
})

onMounted(() => {
  void Promise.all([lib.load(), semantic.load()]).catch(() => undefined)
})

const installedNames = computed(() => (
  scope.value === 'Ancient writings' ? lib.installedGeneralBooks
    : scope.value === 'Scripture' || scope.value === 'Apocrypha' ? lib.installedBibles
      : [...lib.installedBibles, ...lib.installedGeneralBooks]
).map((m) => m.name))

const sourceKey = (kind: SearchHit['kind'], module: string) => `${kind}:${module}`
const installedSources = computed(() => new Set([
  ...lib.installedBibles.map(module => sourceKey('scripture', module.name)),
  ...lib.installedGeneralBooks.map(module => sourceKey('general-book', module.name))
]))
function sourceAvailable(hit: SearchHit): boolean {
  const key = sourceKey(hit.kind, hit.module)
  return installedSources.value.has(key) && !removedSources.has(key)
}
// The cached screen stays mounted while Library updates. Remove obsolete hits
// from the snapshot, and remember removals through any in-flight search (even
// if the same source is reinstalled before the old response arrives).
watch(installedSources, (current, previous) => {
  for (const key of previous) if (!current.has(key)) removedSources.add(key)
  const available = hits.value.filter(sourceAvailable)
  if (available.length !== hits.value.length) hits.value = available
}, { flush: 'sync' })

const scriptureHits = computed(() => {
  const available = hits.value.filter(sourceAvailable)
  if (scope.value === 'Scripture') return available.filter((h) => h.kind === 'scripture')
  if (scope.value === 'Apocrypha') return available.filter((h) => h.kind === 'scripture' && isDeuterocanonicalBook(h.book))
  if (scope.value === 'Ancient writings') return available.filter((h) => h.kind === 'general-book')
  return available
})

const showScripture = computed(() => scope.value !== 'Notes & journal')
const showNotes = computed(() => scope.value === 'Everything' || scope.value === 'Notes & journal')
const notesIncomplete = computed(() => showNotes.value && (!notes.loaded || notes.loadError !== null))
const noteHits = computed<Note[]>(() => {
  if (!showNotes.value || !submittedQuery.value) return []
  const needle = submittedQuery.value.toLowerCase()
  return notes.list.filter((n) =>
    n.title.toLowerCase().includes(needle) ||
    n.body.toLowerCase().includes(needle) ||
    n.tags.some((t) => t.toLowerCase().includes(needle))
  )
})

function temporarilyUnavailable(error: unknown): boolean {
  // Browser fetch rejects network failures with TypeError; HTTP errors retain their status.
  return error instanceof ApiError ? [502, 503, 504].includes(error.status) : error instanceof TypeError
}

function backoff(): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      cancelBackoff = undefined
      resolve()
    }
    const timer = setTimeout(finish, 750)
    cancelBackoff = finish
  })
}

async function run() { await execute() }

async function execute(related = false) {
  const query = q.value.trim()
  invalidate()
  if (!query) { searched.value = false; return }
  if (mode.value === 'meaning' && !semantic.searchable) mode.value = 'exact'
  const activeGeneration = generation
  const requestedMode = mode.value
  const requestedScope = scope.value
  const corpusScope: SearchScope = requestedScope === 'Ancient writings' ? 'ancient-writings'
    : requestedScope === 'Apocrypha' ? 'apocrypha' : requestedScope === 'Scripture' ? 'scripture' : 'all'
  const modules = [...installedNames.value]
  loading.value = true
  error.value = null
  searched.value = true
  if (related && requestedMode === 'exact') {
    relatedFallback.value = 'Meaning search is unavailable. Showing exact-word matches for the selected text.'
  }
  async function searchCorpus(): Promise<SearchHit[]> {
    if (requestedScope === 'Notes & journal' || !modules.length) return []
    if (requestedMode === 'exact') return api.search(query, modules, corpusScope)
    try {
      const result = await api.semanticSearch(query, modules, 50, corpusScope)
      if (!related || result.length || activeGeneration !== generation) return result
    } catch (cause) {
      if (!related || activeGeneration !== generation) throw cause
    }
    if (activeGeneration !== generation) return []
    relatedFallback.value = 'Meaning search returned no matches or could not complete. Showing exact-word matches for the selected text.'
    return api.search(query, modules, corpusScope)
  }
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const corpusResults = await searchCorpus()
        if (activeGeneration !== generation) return
        hits.value = corpusResults.filter(sourceAvailable)
        submittedQuery.value = query
        return
      } catch (e) {
        if (activeGeneration !== generation) return
        if (attempt > 0 || !temporarilyUnavailable(e)) throw e
        retrying.value = true
        await backoff()
        if (activeGeneration !== generation) return
      }
    }
  } catch (e) {
    if (activeGeneration !== generation) return
    const message = e instanceof Error ? e.message.trim() : ''
    error.value = temporarilyUnavailable(e)
      ? 'The server is temporarily unavailable. Please try again.'
      : message
        ? `Search failed: ${message}${/[.!?]$/.test(message) ? '' : '.'} Please try again.`
        : 'Search failed. Please try again.'
    if (requestedMode === 'meaning') void semantic.load().catch(() => undefined)
  } finally {
    if (activeGeneration === generation) {
      loading.value = false
      retrying.value = false
    }
  }
}

function openNote(id: string) {
  notes.select(id)
  ui.go('journal')
}

function openHit(h: SearchHit) {
  if (!sourceAvailable(h)) return
  if (h.kind === 'general-book') {
    ui.openGeneralBook(h.module, h.key)
    return
  }
  void reader.openRef(h.module, h.book, h.chapter, h.verse)
  ui.go('read')
}

function selectScope(next: Scope): void {
  scope.value = next
  if (next === 'Notes & journal') mode.value = 'exact'
  if (searched.value) void run()
}

const highlightPattern = computed(() => {
  const terms = submittedQuery.value.split(/\s+/).filter(Boolean).map(escapeReg)
  return terms.length ? new RegExp(terms.join('|'), 'gi') : null
})

// Match the original snippet, not its HTML representation. Render the segments
// as text nodes with Vue interpolation, so punctuation and literal markup stay intact.
function highlight(text: string, enabled = true): { text: string; marked: boolean }[] {
  const pattern = enabled ? highlightPattern.value : null
  if (!pattern) return [{ text, marked: false }]
  const segments: { text: string; marked: boolean }[] = []
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const start = match.index!
    if (start > cursor) segments.push({ text: text.slice(cursor, start), marked: false })
    segments.push({ text: match[0], marked: true })
    cursor = start + match[0].length
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), marked: false })
  return segments
}
function escapeReg(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const resultCount = computed(() => scriptureHits.value.length + (showNotes.value ? noteHits.value.length : 0))

// A route intent works for both a fresh Search mount and the cached screen. Editing
// the query or navigating away while capability discovery is pending cancels the intent.
watch(() => route.name === 'search' ? route.query.related : undefined, async (phrase) => {
  if (typeof phrase !== 'string' || !phrase.trim()) return
  q.value = phrase.trim()
  scope.value = 'Everything'
  invalidate()
  const activeGeneration = generation
  await Promise.all([lib.load(), semantic.load().catch(() => undefined)])
    .catch(() => undefined)
  if (activeGeneration !== generation || route.name !== 'search' || route.query.related !== phrase) return
  mode.value = semantic.searchable ? 'meaning' : 'exact'
  await execute(true)
}, { immediate: true })
</script>

<template>
  <div class="scroll">
    <div class="wrap">
      <h1 class="serif">
        Search your library
      </h1>
      <div class="subtitle">
        Search installed scripture and ancient writings by exact text or meaning. Notes and journal entries use exact text.
      </div>

      <div class="query-row">
        <input
          v-model="q"
          class="query serif focus-accent"
          aria-label="Search words or phrases"
          placeholder="Search words or phrases…"
          @keydown.enter="run"
        >
        <VoiceInputButton
          v-model="q"
          label="search query"
        />
      </div>

      <div
        class="modes"
        role="group"
        aria-label="Search mode"
      >
        <button
          class="mode"
          :class="{ active: mode === 'exact' }"
          :aria-pressed="mode === 'exact'"
          @click="mode = 'exact'; searched && run()"
        >
          Exact words
        </button>
        <button
          class="mode"
          :class="{ active: mode === 'meaning' }"
          :aria-pressed="mode === 'meaning'"
          :disabled="!semantic.searchable || scope === 'Notes & journal'"
          :title="scope === 'Notes & journal'
            ? 'Notes use exact-text search'
            : semantic.searchable ? 'Rank scripture by semantic similarity' : semantic.statusText"
          @click="mode = 'meaning'; searched && run()"
        >
          By meaning
        </button>
      </div>

      <p
        v-if="relatedFallback"
        class="status"
        role="status"
      >
        {{ relatedFallback }}
      </p>

      <div
        class="semantic-live sr-only"
        aria-live="polite"
      >
        {{ semantic.announcedSearchStatus }}
      </div>
      <div
        v-if="!semantic.searchable || semantic.status.summary || semantic.status.lastError || semantic.error || semantic.status.nextManualRebuildAt"
        class="status"
        role="status"
        aria-live="off"
      >
        <div :class="{ error: semantic.statusHasNotice }">
          {{ semantic.searchStatusText }}
        </div>
        <div v-if="semantic.error">
          {{ semantic.error }}
        </div>
        <div>Exact-word search does not use the semantic index.</div>
        <button
          class="mode"
          type="button"
          @click="ui.openSemanticSettings()"
        >
          Settings → Semantic search
        </button>
      </div>

      <div
        class="scopes"
        role="group"
        aria-label="Search scope"
      >
        <button
          v-for="s in SCOPES"
          :key="s"
          class="scope"
          :aria-pressed="scope === s"
          :style="{
            background: scope === s ? 'var(--accent)' : 'var(--card)',
            color: scope === s ? 'var(--on-accent)' : 'var(--muted)',
            borderColor: scope === s ? 'var(--accent)' : 'var(--line)'
          }"
          @click="selectScope(s)"
        >
          {{ s }}
        </button>
      </div>

      <template v-if="loading">
        <div
          class="status"
          role="status"
        >
          {{ retrying ? 'The server is temporarily unavailable. Retrying…' : 'Searching…' }}
        </div>
      </template>

      <div
        v-else-if="error"
        class="error"
        role="alert"
      >
        <p>{{ error }}</p>
        <button
          class="mode"
          type="button"
          @click="run"
        >
          Retry
        </button>
      </div>

      <template v-else-if="searched">
        <div
          class="count"
          aria-live="polite"
        >
          Showing {{ resultCount }} result{{ resultCount === 1 ? '' : 's' }}
          <template v-if="showScripture && installedNames.length">
            · {{ mode === 'meaning' && !relatedFallback ? 'top 50 corpus matches' : 'up to 50 matches per Scripture module; 200 per ancient writing' }}
          </template>
          <template v-if="showScripture && !installedNames.length">
            · install a translation to search scripture
          </template>
        </div>
        <div
          v-if="notesIncomplete"
          class="status"
          role="status"
        >
          <template v-if="notes.loadError !== null">
            Notes search is incomplete because saved notes could not be loaded.
          </template>
          <template v-else>
            Loading saved notes…
          </template>
        </div>

        <div class="results">
          <button
            v-for="(h, i) in scriptureHits"
            :key="'s' + i"
            type="button"
            class="result hover-line"
            @click="openHit(h)"
          >
            <span class="result-head">
              <span class="rref">{{ h.kind === 'scripture' ? `${h.bookName} ${h.chapter}:${h.verse}` : h.title }}</span>
              <span class="badge">{{ h.module }}</span>
            </span>
            <span class="rtext serif">
              <template
                v-for="(part, index) in highlight(h.content, mode === 'exact' || !!relatedFallback)"
                :key="index"
              >
                <mark v-if="part.marked">{{ part.text }}</mark>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
          </button>

          <button
            v-for="n in (showNotes ? noteHits : [])"
            :key="n.id"
            type="button"
            class="result note-result hover-line"
            @click="openNote(n.id)"
          >
            <span class="result-head">
              <span class="rref">{{ n.title }}</span>
              <span class="badge">Your journal</span>
            </span>
            <span class="rtext-note">
              <template
                v-for="(part, index) in highlight(n.body.slice(0, 200))"
                :key="index"
              >
                <mark v-if="part.marked">{{ part.text }}</mark>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
          </button>

          <div
            v-if="resultCount === 0 && !notesIncomplete"
            class="status"
          >
            No matches for “{{ q }}”. Try different words, or broaden the scope.
          </div>
        </div>
      </template>

      <div
        v-else
        class="status hint"
      >
        Type a word or phrase and press Enter.
      </div>
    </div>
  </div>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.scroll {
  flex: 1;
  overflow-y: auto;
}
.wrap {
  max-width: 720px;
  margin: 0 auto;
  padding: 64px 32px 100px;
}
h1 {
  font-weight: 500;
  font-size: 34px;
  margin: 0 0 6px;
}
.subtitle {
  font-size: 13px;
  color: var(--muted);
  margin-bottom: 26px;
}
.query {
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
  background: var(--card);
  border: 1.5px solid var(--line);
  border-radius: 12px;
  padding: 16px 18px;
  font-size: 17px;
  color: var(--ink);
  outline: none;
}
.query-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.query-row :deep(.voice-button) {
  width: 52px;
  height: 52px;
  border-radius: 12px;
}
.modes {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.mode {
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 7px 12px;
  background: var(--card);
  color: var(--muted);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
}
.mode.active {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}
.mode:disabled {
  cursor: default;
  opacity: 0.5;
}
.mode-note {
  min-width: 0;
  color: var(--muted);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scopes {
  display: flex;
  gap: 8px;
  margin: 14px 0 30px;
  flex-wrap: wrap;
}
.scope {
  border: 1px solid var(--line);
  border-radius: 20px;
  padding: 6px 14px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.count {
  font-size: 11px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 12px;
}
.results {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.result {
  width: 100%;
  text-align: left;
  font: inherit;
  color: var(--ink);
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 11px;
  padding: 16px 18px;
  cursor: pointer;
}
.note-result {
  border-left: 3px solid var(--gold);
}
.result-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.rref {
  font-size: 14px;
  font-weight: 700;
}
.badge {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 2px 7px;
}
.rtext {
  font-size: 15.5px;
  line-height: 1.6;
}
.rtext-note {
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--ink);
}
.rtext :deep(mark),
.rtext-note :deep(mark) {
  background: rgba(201, 162, 39, 0.28);
  border-radius: 2px;
  padding: 0 2px;
  color: inherit;
}
.status {
  font-size: 13px;
  color: var(--muted);
  padding: 8px 0;
}
.hint {
  padding-top: 4px;
}
.error {
  font-size: 13px;
  color: var(--accent);
}
@media (max-width: 768px) {
  .wrap {
    padding: 36px 16px 80px;
  }
  .modes {
    flex-wrap: wrap;
  }
  .mode-note {
    flex-basis: 100%;
    white-space: normal;
  }
}
</style>
