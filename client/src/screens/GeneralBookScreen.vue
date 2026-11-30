<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useLibrary } from '../stores/library'
import { useUi } from '../stores/ui'
import { api, type GeneralBookEntry } from '../services/api'

const route = useRoute()
const router = useRouter()
const library = useLibrary()
const ui = useUi()

const entries = ref<GeneralBookEntry[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const loadedModule = ref<string | null>(null)
const textEl = ref<HTMLElement | null>(null)
let generation = 0

const moduleName = computed(() => (route.name === 'book' && typeof route.params.module === 'string' ? route.params.module : ''))
const requestedEntry = computed(() => (typeof route.query.entry === 'string' ? route.query.entry : null))
const module = computed(() => library.installedGeneralBooks.find((candidate) => candidate.name === moduleName.value))
const installed = computed(() => library.loaded && !!module.value)

const entryIndex = computed(() => {
  if (!entries.value.length) return -1
  if (requestedEntry.value === null) return 0
  return entries.value.findIndex((entry) => entry.key === requestedEntry.value)
})
const missingEntry = computed(() => entries.value.length > 0 && entryIndex.value < 0)
const current = computed(() => entries.value[entryIndex.value < 0 ? 0 : entryIndex.value] ?? null)
const position = computed(() => (entryIndex.value < 0 ? 0 : entryIndex.value))
const canPrevious = computed(() => entries.value.length > 0 && position.value > 0)
const canNext = computed(() => entries.value.length > 0 && position.value < entries.value.length - 1)

onMounted(() => { void library.load().catch(() => undefined) })

async function loadEntries(name: string): Promise<void> {
  const request = ++generation
  loading.value = true
  error.value = null
  entries.value = []
  loadedModule.value = null
  try {
    const result = await api.generalBookEntries(name)
    if (request !== generation) return
    entries.value = result
    loadedModule.value = name
  } catch (cause) {
    if (request !== generation) return
    const message = cause instanceof Error ? cause.message.trim() : ''
    error.value = message ? `Could not load ${name}: ${message}` : `Could not load ${name}.`
  } finally {
    if (request === generation) loading.value = false
  }
}

watch([moduleName, installed], ([name, isInstalled]) => {
  if (!name || !isInstalled) {
    generation += 1
    entries.value = []
    loadedModule.value = null
    loading.value = false
    return
  }
  if (loadedModule.value !== name) void loadEntries(name)
}, { immediate: true })

// A new entry starts at its top, the way a new Bible chapter does.
watch(() => current.value?.key, () => { textEl.value?.scrollTo?.({ top: 0 }) })

function goToEntry(key: string): void {
  if (!moduleName.value || key === current.value?.key) return
  // Entry navigation belongs in Back/Forward history, like Bible chapter navigation.
  void router.push({ name: 'book', params: { module: moduleName.value }, query: { entry: key } })
}

function step(delta: number): void {
  const target = entries.value[position.value + delta]
  if (target) goToEntry(target.key)
}

function pickBook(name: string): void {
  if (name && name !== moduleName.value) ui.openGeneralBook(name)
}

function entryLabel(entry: GeneralBookEntry): string {
  return `${'\u2003'.repeat(Math.min(entry.depth, 6))}${entry.title}`
}

function leave(): void {
  if (window.history.state?.back) router.back()
  else ui.go('library')
}
</script>

<template>
  <div class="book-screen">
    <header class="bar">
      <button
        class="leave"
        type="button"
        aria-label="Close book"
        @click="leave"
      >
        ← <span class="leave-label">Close book</span>
      </button>
      <label class="picker">
        <span class="sr-only">Choose ancient writing</span>
        <select
          :value="moduleName"
          :disabled="!library.installedGeneralBooks.length"
          @change="pickBook(($event.target as HTMLSelectElement).value)"
        >
          <option
            v-if="!module"
            :value="moduleName"
          >
            {{ moduleName }}
          </option>
          <option
            v-for="book in library.installedGeneralBooks"
            :key="book.name"
            :value="book.name"
          >
            {{ book.description || book.name }}
          </option>
        </select>
      </label>
      <label
        v-if="entries.length"
        class="picker"
      >
        <span class="sr-only">Choose entry</span>
        <select
          :value="current?.key"
          @change="goToEntry(($event.target as HTMLSelectElement).value)"
        >
          <option
            v-for="entry in entries"
            :key="entry.key"
            :value="entry.key"
          >
            {{ entryLabel(entry) }}
          </option>
        </select>
      </label>
    </header>

    <div
      ref="textEl"
      class="body"
    >
      <main class="page">
        <div
          v-if="!library.loaded && library.error"
          class="status"
          role="alert"
        >
          {{ library.error }}
        </div>
        <div
          v-else-if="!library.loaded"
          class="status"
          role="status"
        >
          Loading your library…
        </div>
        <div
          v-else-if="!module"
          class="status"
          role="status"
        >
          <p>{{ moduleName || 'This book' }} is not installed as a readable general book.</p>
          <button
            class="link"
            type="button"
            @click="ui.go('library')"
          >
            Open the Library →
          </button>
        </div>
        <div
          v-else-if="loading"
          class="status"
          role="status"
        >
          Loading {{ module.description || module.name }}…
        </div>
        <div
          v-else-if="error"
          class="status error"
          role="alert"
        >
          <p>{{ error }}</p>
          <button
            class="link"
            type="button"
            @click="loadEntries(module.name)"
          >
            Retry
          </button>
        </div>
        <div
          v-else-if="!entries.length"
          class="status"
          role="status"
        >
          {{ module.name }} returned no readable entries.
        </div>
        <article
          v-else-if="current"
          class="entry"
          aria-labelledby="general-book-entry-title"
        >
          <p
            v-if="missingEntry"
            class="notice"
            role="status"
          >
            That entry is not in {{ module.name }}. Showing the first entry instead.
          </p>
          <p class="eyebrow">
            {{ module.description || module.name }} · {{ position + 1 }} of {{ entries.length }}
          </p>
          <h1
            id="general-book-entry-title"
            class="serif"
          >
            {{ current.title }}
          </h1>
          <p
            v-if="current.key !== current.title"
            class="key"
          >
            {{ current.key }}
          </p>
          <div
            v-if="current.content"
            class="text serif"
          >
            {{ current.content }}
          </div>
          <p
            v-else
            class="empty-entry"
          >
            This section has no text of its own. Continue to the next entry.
          </p>
        </article>
      </main>
    </div>

    <nav
      v-if="entries.length"
      class="steps"
      aria-label="Entry navigation"
    >
      <button
        type="button"
        :disabled="!canPrevious"
        aria-label="Previous entry"
        @click="step(-1)"
      >
        ← <span class="step-label">{{ canPrevious ? entries[position - 1]?.title : 'Previous' }}</span>
      </button>
      <button
        type="button"
        :disabled="!canNext"
        aria-label="Next entry"
        @click="step(1)"
      >
        <span class="step-label">{{ canNext ? entries[position + 1]?.title : 'Next' }}</span> →
      </button>
    </nav>
  </div>
</template>

<style scoped>
.book-screen { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 16px; border-bottom: 1px solid var(--line); }
.leave { min-height: 44px; border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; background: var(--card); color: var(--ink); cursor: pointer; font: inherit; font-size: 13px; font-weight: 600; }
.picker { flex: 1 1 180px; min-width: 0; }
.picker select { width: 100%; min-height: 44px; box-sizing: border-box; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); padding: 8px 10px; font: inherit; font-size: 13px; text-overflow: ellipsis; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.body { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; }
.page { max-width: 660px; margin: 0 auto; padding: 48px 32px 80px; box-sizing: border-box; }
.eyebrow { margin: 0 0 10px; color: var(--muted); font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; overflow-wrap: anywhere; }
h1 { margin: 0 0 6px; font-size: 34px; font-weight: 500; line-height: 1.2; overflow-wrap: anywhere; }
.key { margin: 0 0 22px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.text { margin-top: 22px; font-size: calc(var(--reader-font-base, 20px) * var(--vs, 1)); line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ink); }
.empty-entry, .status { color: var(--muted); font-size: 14px; line-height: 1.6; }
.error { color: var(--accent); }
.notice { margin: 0 0 18px; padding: 10px 12px; border-radius: 8px; background: var(--card); border: 1px solid var(--line); color: var(--muted); font-size: 13px; }
.link { border: 0; background: none; padding: 0; color: var(--accent); cursor: pointer; font: inherit; font-size: 13px; font-weight: 600; }
.steps { display: flex; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--line); background: var(--paper); }
.steps button { flex: 1 1 0; min-width: 0; min-height: 44px; display: flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); cursor: pointer; font: inherit; font-size: 13px; }
.steps button:disabled { opacity: 0.5; cursor: default; }
.step-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 768px) {
  .book-screen { --reader-font-base: 18px; }
  .bar { padding: 8px 12px; }
  .picker { flex-basis: 100%; }
  .page { padding: 28px 18px 48px; }
  h1 { font-size: 27px; }
  .steps { padding: 8px 12px; }
}
@media (max-width: 420px) {
  .leave-label { display: none; }
}
</style>
