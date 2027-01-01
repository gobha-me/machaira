<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useLibrary, type LibraryCategory } from '../stores/library'
import { useAuth } from '../stores/auth'
import { useUi } from '../stores/ui'
import { api, ApiError, type ModuleInfo } from '../services/api'
import ModalDialog from '../components/ui/ModalDialog.vue'
import SourceRow from '../components/ui/SourceRow.vue'
import { storageSize } from '../utils/storageSize'

const UNINSTALL_USAGE_TIMEOUT_MS = 2_000

const library = useLibrary()
const auth = useAuth()
const ui = useUi()
const selectedId = ref<string | null>(null)
const selected = computed(() => library.modules.find(module => module.id === selectedId.value) ?? null)
const selectedInstalling = computed(() => selected.value ? library.installing.has(selected.value.id) : false)
const selectedInstallIssue = computed(() => selected.value ? library.installIssues[selected.value.id] : undefined)
// If the catalog no longer contains this exact repository source, close rather
// than showing stale metadata or reopening when a later catalog adds it again.
watch(selected, module => { if (!module) selectedId.value = null }, { flush: 'sync' })
const fileInput = ref<HTMLInputElement | null>(null)
const healthOpen = ref(false)
const importMessage = ref('')
const removeError = ref('')
const checkingUninstall = shallowRef<{ name: string; controller: AbortController }>()
const uninstallConfirmation = shallowRef<{
  name: string; bytes: number | 'unknown'; cacheImpact: string; opener: HTMLButtonElement
}>()
let uninstallView = 0
const indexingError = ref('')
const savingIndexPreference = ref(new Set<string>())

const categories: Array<{ key: LibraryCategory; label: string }> = [
  { key: 'all', label: 'All' }, { key: 'installed', label: 'Installed' },
  { key: 'scripture', label: 'Bibles' }, { key: 'deuterocanon', label: 'Deuterocanon' },
  { key: 'ancient-writings', label: 'Ancient writings' },
  { key: 'commentary', label: 'Commentaries' }, { key: 'lexicon', label: 'Lexicons' }
]

const canonModules = computed(() => library.modules.filter((module) => module.collection === 'deuterocanon'))

// A catalog mention alone does not establish coverage of all three books.
const MEQABYAN = /meqabyan|maccabees\s+\(?ethiopi|ethiopian\s+maccabees/i
const meqabyanListed = computed(() => library.modules.some((module) =>
  MEQABYAN.test(`${module.name} ${module.description} ${module.about}`)))

function readBook(name: string): void {
  selectedId.value = null
  ui.openGeneralBook(name)
}

onMounted(() => { void library.load() })
onBeforeUnmount(disarmUninstall)
watch([selectedId, () => auth.isAdmin ? auth.user?.id : undefined], disarmUninstall, { flush: 'sync' })

function disarmUninstall(): void {
  uninstallView++
  checkingUninstall.value?.controller.abort()
  checkingUninstall.value = undefined
  uninstallConfirmation.value = undefined
}

function showDetails(module: ModuleInfo): void {
  removeError.value = ''
  indexingError.value = ''
  selectedId.value = module.id
}

function removalPending(name: string): boolean {
  return checkingUninstall.value?.name === name || library.removing.has(name)
}

async function requestUninstall(name: string, trigger: MouseEvent): Promise<void> {
  if (!auth.isAdmin || checkingUninstall.value || uninstallConfirmation.value || library.removing.has(name)) return
  const opener = trigger.currentTarget
  if (!(opener instanceof HTMLButtonElement)) return
  const controller = new AbortController()
  const attempt = { name, controller }
  checkingUninstall.value = attempt
  const { signal } = controller
  let onAbort = () => {}
  const interrupted = new Promise<undefined>(resolve => {
    onAbort = () => resolve(undefined)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const timer = setTimeout(() => controller.abort(), UNINSTALL_USAGE_TIMEOUT_MS)
  // Race the full usage read so abort also releases a stalled adapter.
  const usage = await Promise.race([interrupted, api.ttsCacheUsage(signal)]).catch(() => undefined).finally(() => {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  })
  // Only the current attempt can open the confirmation, including after its deadline.
  if (checkingUninstall.value !== attempt) return
  checkingUninstall.value = undefined
  if (!opener.isConnected || !library.isInstalled(name) || library.removing.has(name)) return

  const translations = Array.isArray(usage?.translations) ? usage.translations : undefined
  const translation = translations?.find(row => row.module === name)
  if (translations && (!translation || translation.reclaimableBytes === 0)) {
    await uninstall(name, 0, opener)
    return
  }

  const bytes = translation?.reclaimableBytes
  openUninstallConfirmation(name, typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 'unknown', opener)
}

function openUninstallConfirmation(name: string, bytes: number | 'unknown', opener: HTMLButtonElement): void {
  const cacheImpact = bytes === 'unknown' ? 'Its cached audio will also be removed.'
    : bytes === 0 ? ''
      : `Its cached audio (${storageSize(bytes)}) will also be removed.`
  uninstallConfirmation.value = { name, bytes, cacheImpact, opener }
}

function confirmUninstall(): void {
  const confirmation = uninstallConfirmation.value
  if (!confirmation) return
  uninstallConfirmation.value = undefined
  void uninstall(confirmation.name, confirmation.bytes, confirmation.opener)
}

async function uninstall(name: string, confirmedBytes: number | 'unknown', opener: HTMLButtonElement): Promise<void> {
  if (!auth.isAdmin || !library.isInstalled(name) || library.removing.has(name)) return
  const view = uninstallView
  const fromDetails = selected.value?.name === name
  if (fromDetails) removeError.value = ''
  try {
    await library.uninstall(name, confirmedBytes)
    if (selected.value?.name === name) selectedId.value = null
  } catch (error) {
    const confirmation = error instanceof ApiError ? error.cacheConfirmation : undefined
    if (confirmation !== undefined) {
      if (view === uninstallView && auth.isAdmin && opener.isConnected && library.isInstalled(name)
        && !uninstallConfirmation.value && !checkingUninstall.value) {
        openUninstallConfirmation(name, confirmation, opener)
      }
      return
    }
    const status = error instanceof ApiError ? error.status : null
    const message = status === 403
      ? 'Only an administrator can remove translations.'
      : status === 404
        ? 'This translation is no longer installed.'
        : status === 500
          ? 'Could not remove this translation. Please try again.'
          : `Remove failed for ${name}: ${(error as Error).message}`
    if (selected.value?.name === name) removeError.value = message
    else if (!fromDetails) library.error = message
  }
}

async function changeVisibility(module: ModuleInfo, visible: boolean): Promise<void> {
  if (library.changingVisibility.has(module.name)) return
  removeError.value = ''
  try {
    await library.setTranslationVisibility(module.name, visible)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not change translation visibility'
    if (selected.value?.name === module.name) removeError.value = message
    else library.error = message
  }
}

async function changePin(module: ModuleInfo, pinned: boolean): Promise<void> {
  if (library.changingVisibility.has(module.name)) return
  removeError.value = ''
  try {
    await library.setTranslationPin(module.name, pinned)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not change translation pin'
    if (selected.value?.name === module.name) removeError.value = message
    else library.error = message
  }
}

async function importFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  importMessage.value = ''
  try {
    const names = await library.importSword(file)
    importMessage.value = `Imported ${names.join(', ')}`
  } catch { /* store displays the actionable error */ }
  input.value = ''
}

function aiEnabled(module: ModuleInfo): boolean {
  return module.aiEligibility === 'public-domain' || library.preferences[module.name] === true
}

function aiIndexingHelp(module: ModuleInfo): string {
  if (module.aiEligibility === 'public-domain') return 'Automatically eligible: repository marks this public domain.'
  if (!module.corpusSourceIdentity) return 'Refresh Library to review this source before enabling shared indexing.'
  return 'Off until you review the license and opt in.'
}

async function toggleAi(module: ModuleInfo, event: MouseEvent): Promise<void> {
  const input = event.currentTarget as HTMLInputElement
  const committed = aiEnabled(module)
  const enabled = !committed
  // Cancelling restores the pre-click value. Skip it if the native flip already corrected stale DOM.
  if (input.checked !== committed) event.preventDefault()
  input.checked = committed
  if (savingIndexPreference.value.has(module.name)) return

  indexingError.value = ''
  if (enabled && module.aiEligibility === 'review-required') {
    if (!module.corpusSourceIdentity) return
    const source = [
      'Repository: ' + (module.repository || 'not specified'),
      'Version: ' + (module.version || 'not specified'),
      'License: ' + (module.distributionLicense || 'not specified')
    ].join('\n')
    const accepted = window.confirm('Allow ' + module.name
      + ' to be sent to the shared embedding provider? Review the installed source and its license first.\n\n' + source)
    if (!accepted) return
  }
  const generation = library.generation
  savingIndexPreference.value.add(module.name)
  try {
    await library.setAiEnabled(module, enabled)
  } catch (error) {
    if (selectedId.value === module.id && library.generation === generation) {
      const message = error instanceof ApiError && error.message ? error.message : 'Please try again.'
      indexingError.value = `Could not save shared indexing preference. ${message}`
    }
  } finally {
    savingIndexPreference.value.delete(module.name)
  }
}
</script>

<template>
  <div class="scroll">
    <div class="wrap">
      <header class="header">
        <div>
          <p class="eyebrow">
            Source library
          </p>
          <h1 class="serif">
            Build your study corpus
          </h1>
          <p class="intro">
            Install legally distributed SWORD texts for reading, search, and—when you allow it—local or hosted language tools.
          </p>
        </div>
        <div class="header-actions">
          <button
            v-if="auth.isAdmin"
            class="secondary"
            @click="fileInput?.click()"
          >
            Import SWORD ZIP
          </button>
          <input
            ref="fileInput"
            aria-label="Import SWORD ZIP"
            hidden
            type="file"
            accept=".zip,application/zip"
            @change="importFile"
          >
          <button
            class="primary"
            :disabled="library.loading"
            @click="library.load(true)"
          >
            {{ library.loading ? 'Refreshing…' : 'Refresh sources' }}
          </button>
        </div>
      </header>

      <button
        class="health"
        :class="{ warning: library.repositoryProblems.length }"
        @click="healthOpen = !healthOpen"
      >
        <span class="dot" />
        <span
          class="health-icon"
          aria-hidden="true"
        >{{ library.repositoryProblems.length ? '!' : '\u2713' }}</span>
        <span>{{ library.repositoryProblems.length ? `${library.repositoryProblems.length} source refresh failed; cached catalog in use` : `${library.diagnostics.length} repositories · ${library.modules.length.toLocaleString()} sources` }}</span>
        <span class="chevron">{{ healthOpen ? '−' : '+' }}</span>
      </button>
      <div
        v-if="healthOpen"
        class="health-detail"
      >
        <div
          v-for="repo in library.diagnostics"
          :key="repo.name"
        >
          <strong>{{ repo.name }}</strong><span>{{ repo.moduleCount.toLocaleString() }} modules · {{ repo.status }}</span>
        </div>
      </div>

      <p
        v-if="library.error"
        class="error"
        role="alert"
      >
        {{ library.error }}
      </p>
      <p
        v-if="importMessage"
        class="success"
        role="status"
      >
        {{ importMessage }}
      </p>

      <section
        v-if="library.loaded"
        class="canon-callout"
      >
        <div>
          <p class="eyebrow">
            Canon collection
          </p>
          <h2 class="serif">
            Beyond a single table of contents
          </h2>
          <p>Compare editions with Deuterocanon and discover legally distributed ancient writings such as Enoch or Jubilees. Coverage is shown per exact module version—never inferred from a title.</p>
        </div>
        <button @click="library.category = 'deuterocanon'">
          Explore {{ canonModules.length }} sources
        </button>
      </section>

      <section
        v-if="library.loaded"
        class="controls"
      >
        <div class="search">
          <span>⌕</span><input
            v-model="library.query"
            aria-label="Search sources"
            type="search"
            placeholder="Search title, language, repository, license, or book…"
          >
        </div>
        <select
          v-model="library.language"
          aria-label="Source language"
        >
          <option value="">
            All languages
          </option><option
            v-for="language in library.languages"
            :key="language.code"
            :value="language.code"
          >
            {{ language.label }} ({{ language.count }})
          </option>
        </select>
      </section>
      <nav
        v-if="library.loaded"
        class="categories"
        aria-label="Library categories"
      >
        <button
          v-for="category in categories"
          :key="category.key"
          :class="{ active: library.category === category.key }"
          @click="library.category = category.key"
        >
          {{ category.label }}
        </button>
      </nav>

      <div
        v-if="!library.loaded && library.loading"
        class="empty"
      >
        Loading the official SWORD catalogs…
      </div>
      <template v-else-if="library.loaded">
        <div class="result-head">
          <span>{{ library.filteredModules.length.toLocaleString() }} sources</span><span>{{ library.installedCount }} installed</span>
        </div>
        <div class="grid">
          <SourceRow
            v-for="module in library.filteredModules"
            :key="module.id"
            :module="module"
            :installing="library.installing.has(module.id)"
            :progress="library.progress[module.id] ?? 0"
            :refresh-required="library.installIssues[module.id]?.refreshRequired"
            :refreshing="library.loading"
            :can-remove="auth.isAdmin"
            :can-change-visibility="auth.state === 'authenticated'"
            :changing-visibility="library.changingVisibility.has(module.name)"
            :removing="removalPending(module.name)"
            @install="library.install"
            @refresh="library.refreshInstalled"
            @uninstall="requestUninstall"
            @visibility="changeVisibility"
            @details="showDetails"
            @read="readBook"
          />
        </div>
        <p
          v-if="library.category === 'ancient-writings'"
          class="coverage-note"
          role="note"
        >
          <template v-if="meqabyanListed">
            Availability of the full set of 1–3 Meqabyan in English has not been verified in your configured SWORD repositories. A complete English Ethiopian canon is not guaranteed.
          </template>
          <template v-else>
            1–3 Meqabyan are not published in your configured SWORD repositories. A complete English Ethiopian canon is unavailable from those sources.
          </template>
        </p>
        <div
          v-if="!library.filteredModules.length"
          class="empty"
        >
          No sources match these filters.
        </div>
      </template>
    </div>

    <ModalDialog
      v-if="selected"
      labelledby="library-details-title"
      placement="end"
      @close="selectedId = null"
    >
      <aside class="drawer">
        <button
          class="close"
          aria-label="Close details"
          @click="selectedId = null"
        >
          ×
        </button>
        <p class="eyebrow">
          {{ selected.repository || 'Local import' }}
        </p>
        <h2
          id="library-details-title"
          class="serif"
        >
          {{ selected.description || selected.name }}
        </h2>
        <p class="muted">
          {{ selected.name }} · {{ selected.language.toUpperCase() }}<template v-if="selected.version">
            · version {{ selected.version }}
          </template>
        </p>
        <p v-if="selected.about">
          {{ selected.about }}
        </p>
        <dl>
          <div><dt>Kind</dt><dd>{{ selected.kind }}</dd></div>
          <div><dt>Tradition</dt><dd>{{ selected.tradition || 'Not audited' }}</dd></div>
          <div><dt>License</dt><dd>{{ selected.distributionLicense || 'Not specified by repository' }}</dd></div>
          <div><dt>Versification</dt><dd>{{ selected.versification || 'Not specified' }}</dd></div>
          <div><dt>Coverage evidence</dt><dd>{{ selected.coverageSource === 'unknown' ? 'This exact version has not been audited yet' : selected.coverageSource }}</dd></div>
          <div><dt>Edition coverage</dt><dd>{{ selected.coverageSummary }}</dd></div>
        </dl>
        <div
          v-if="selected.coverage.length"
          class="coverage"
        >
          <span
            v-for="book in selected.coverage"
            :key="book"
          >{{ book }}</span>
        </div>
        <label
          v-if="auth.isAdmin && selected.installed && !selectedInstalling && (selected.kind === 'scripture' || selected.kind === 'general-book')"
          class="ai-toggle"
        >
          <input
            type="checkbox"
            aria-labelledby="library-ai-indexing-label"
            aria-describedby="library-ai-indexing-help"
            :checked="aiEnabled(selected)"
            :disabled="selected.aiEligibility === 'public-domain' || (!aiEnabled(selected) && !selected.corpusSourceIdentity)"
            :aria-disabled="savingIndexPreference.has(selected.name) || undefined"
            :aria-busy="savingIndexPreference.has(selected.name)"
            @click="toggleAi(selected, $event)"
          >
          <span>
            <strong id="library-ai-indexing-label">Allow AI and semantic indexing for everyone</strong>
            <small id="library-ai-indexing-help">{{ aiIndexingHelp(selected) }}</small>
          </span>
        </label>
        <p
          v-if="indexingError"
          class="error"
          role="alert"
        >
          {{ indexingError }}
        </p>
        <p v-if="selected.installed && selected.visible === false">
          Hidden from your reader. The translation remains installed for other accounts.
        </p>
        <div
          v-if="auth.isAdmin && selected.references"
          class="translation-references"
        >
          <p><strong>{{ selected.references.total }} references</strong></p>
          <p>Visible accounts: {{ selected.references.visibleAccounts }} · Account default/compare pins: {{ selected.references.memberPins }} · Admin pin: {{ selected.references.adminPinned ? 'Yes' : 'No' }}</p>
          <button
            class="secondary"
            :aria-pressed="selected.references.adminPinned"
            :aria-disabled="library.changingVisibility.has(selected.name)"
            :aria-busy="library.changingVisibility.has(selected.name)"
            @click="changePin(selected, !selected.references.adminPinned)"
          >
            {{ selected.references.adminPinned ? 'Unpin translation' : 'Pin translation' }}
          </button>
        </div>
        <div class="drawer-actions">
          <button
            v-if="selectedInstalling || (!selected.installed && !selectedInstallIssue?.refreshRequired)"
            class="primary"
            :disabled="!selected.repository || selectedInstalling"
            :aria-busy="selectedInstalling"
            @click="library.install(selected)"
          >
            Install from {{ selected.repository }}
          </button>
          <button
            v-else-if="!selected.installed"
            class="primary"
            :disabled="library.loading"
            :aria-busy="library.loading"
            @click="library.refreshInstalled()"
          >
            Refresh catalog
          </button>
          <template v-else>
            <button
              v-if="selected.kind === 'general-book'"
              class="primary"
              @click="readBook(selected.name)"
            >
              Read
            </button>
            <button
              v-if="auth.state === 'authenticated' && selected.kind === 'scripture' && selected.visible !== undefined"
              class="secondary"
              :aria-disabled="library.changingVisibility.has(selected.name)"
              :aria-busy="library.changingVisibility.has(selected.name)"
              @click="changeVisibility(selected, selected.visible === false)"
            >
              {{ selected.visible === false ? 'Add' : auth.isAdmin ? 'Hide from my library' : 'Remove' }}
            </button>
            <button
              v-if="auth.isAdmin"
              class="secondary"
              :aria-disabled="removalPending(selected.name)"
              :aria-busy="removalPending(selected.name)"
              @click="requestUninstall(selected.name, $event)"
            >
              Remove
            </button>
          </template>
        </div>
        <p
          v-if="selectedInstalling"
          role="status"
        >
          Installing {{ library.progress[selected.id] ?? 0 }}%{{ library.loading ? ' — refreshing catalog' : '' }}
        </p>
        <p
          v-else-if="selectedInstallIssue && !selected.installed"
          class="error"
          role="alert"
        >
          {{ selectedInstallIssue.message }}
        </p>
        <p
          v-if="removeError"
          class="error"
          role="alert"
        >
          {{ removeError }}
        </p>
      </aside>
    </ModalDialog>
    <ModalDialog
      v-if="uninstallConfirmation"
      labelledby="library-uninstall-title"
      describedby="library-uninstall-description"
      :return-focus="uninstallConfirmation.opener"
      @close="uninstallConfirmation = undefined"
    >
      <div class="uninstall-dialog">
        <h2 id="library-uninstall-title">
          Uninstall {{ uninstallConfirmation.name }} for everyone?
        </h2>
        <p id="library-uninstall-description">
          Every account loses access until it's installed again.
          <template v-if="uninstallConfirmation.cacheImpact">
            <br>{{ uninstallConfirmation.cacheImpact }}
          </template>
        </p>
        <div class="uninstall-dialog-actions">
          <button
            class="secondary"
            type="button"
            @click="uninstallConfirmation = undefined"
          >
            Cancel
          </button>
          <button
            class="primary"
            type="button"
            :disabled="removalPending(uninstallConfirmation.name)"
            @click="confirmUninstall"
          >
            Uninstall
          </button>
        </div>
      </div>
    </ModalDialog>
  </div>
</template>

<style scoped>
.uninstall-dialog {
  box-sizing: border-box;
  width: min(100%, 440px);
  min-width: 0;
  max-height: calc(100dvh - 40px);
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--paper);
  color: var(--ink);
}
.uninstall-dialog h2 { margin: 0; font-size: 1.25rem; }
.uninstall-dialog-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.uninstall-dialog-actions button { min-width: 44px; min-height: 44px; }
.uninstall-dialog-actions button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.drawer-actions .secondary { min-width: 44px; min-height: 44px; }
.drawer-actions .secondary[aria-disabled="true"] { opacity: .55; cursor: default; }
.scroll{flex:1;overflow-y:auto}.wrap{max-width:1080px;margin:0 auto;padding:56px 32px 100px}.header{display:flex;gap:32px;justify-content:space-between;align-items:flex-end}.eyebrow{margin:0 0 8px;color:var(--accent);font-size:1rem;font-weight:700}h1{margin:0;font-size:38px;font-weight:500}.intro{max-width:650px;margin:8px 0 0;color:var(--muted);font-size:1rem;line-height:1.55}.header-actions{display:flex;gap:8px;flex-shrink:0}button,select,input{font:inherit}.primary,.secondary{border-radius:8px;padding:10px 14px;font-size:12px;font-weight:650;cursor:pointer}.primary{border:1px solid var(--accent);background:var(--accent);color:var(--on-accent)}.secondary{border:1px solid var(--line);background:var(--card);color:var(--ink)}button:disabled{opacity:.55;cursor:default}.health{display:flex;width:100%;align-items:center;gap:9px;margin:26px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--muted);cursor:pointer;font-size:11px}.health.warning{color:var(--gold)}.dot{width:7px;height:7px;border-radius:50%;background:#4f9b70}.warning .dot{background:var(--gold)}.chevron{margin-left:auto}.health-detail{padding:8px 12px;border:1px solid var(--line);border-top:0;border-radius:0 0 9px 9px}.health-detail div{display:flex;justify-content:space-between;padding:4px;font-size:11px;color:var(--muted)}.canon-callout{display:grid;grid-template-columns:1fr auto;gap:28px;align-items:center;margin:28px 0;padding:25px;border-radius:16px;background:linear-gradient(120deg,color-mix(in oklab,var(--accent) 12%,var(--card)),var(--card));border:1px solid color-mix(in oklab,var(--accent) 20%,var(--line))}.canon-callout h2{margin:0;font-size:25px}.canon-callout p:not(.eyebrow){max-width:700px;margin:7px 0 0;color:var(--muted);font-size:1rem;line-height:1.55}.canon-callout button{border:0;border-radius:8px;padding:10px 14px;background:var(--ink);color:var(--paper);font-size:11px;font-weight:700;cursor:pointer}.controls{display:grid;grid-template-columns:1fr 210px;gap:10px}.search{position:relative}.search span{position:absolute;left:13px;top:10px;color:var(--muted)}.search input,select{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--ink);padding:10px 12px;font-size:12px}.search input{padding-left:34px}.categories{display:flex;gap:7px;overflow-x:auto;padding:13px 0 25px}.categories button{white-space:nowrap;border:1px solid var(--line);border-radius:999px;background:var(--card);color:var(--muted);padding:7px 11px;font-size:11px;cursor:pointer}.categories button.active{border-color:var(--accent);background:var(--accent);color:var(--on-accent)}.result-head{display:flex;justify-content:space-between;margin-bottom:10px;color:var(--muted);font-size:11px}.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.coverage-note{margin:18px 0 0;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--muted);font-size:1rem;line-height:1.55}.empty{padding:50px 0;text-align:center;color:var(--muted);font-size:13px}.error,.success{padding:10px 12px;border-radius:8px;font-size:12px}.error{color:var(--accent);background:color-mix(in oklab,var(--accent) 8%,transparent)}.success{color:#4f9b70}.drawer{width:min(440px,90vw);height:100%;box-sizing:border-box;overflow:auto;padding:36px 30px;background:var(--paper);color:var(--ink);box-shadow:-12px 0 40px #0003}.close{float:right;border:0;background:none;color:var(--muted);font-size:27px;cursor:pointer}.drawer h2{font-size:28px;margin:0 0 5px}.muted{color:var(--muted);font-size:1rem}.drawer>p:not(.eyebrow,.muted){font-size:1rem;line-height:1.6}dl{margin:25px 0}dl div{display:grid;grid-template-columns:120px 1fr;gap:10px;padding:9px 0;border-bottom:1px solid var(--line);font-size:12px}dt{color:var(--muted)}dd{margin:0;font-size:1rem;line-height:1.5;overflow-wrap:anywhere}.coverage{display:flex;flex-wrap:wrap;gap:6px}.coverage span{padding:5px 8px;border-radius:6px;background:var(--soft);font-size:10px}.ai-toggle{display:flex;gap:10px;margin:24px 0;padding:13px;border:1px solid var(--line);border-radius:10px;font-size:12px}.ai-toggle small{display:block;margin-top:4px;color:var(--muted);font-size:1rem;line-height:1.5}.drawer-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:25px}.drawer-actions .primary{flex:1}@media(max-width:850px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.header{align-items:flex-start;flex-direction:column}.canon-callout{grid-template-columns:1fr}}@media(max-width:560px){.wrap{padding:34px 16px 80px}.grid{grid-template-columns:1fr}.controls{grid-template-columns:1fr}.header-actions{width:100%}.header-actions button{flex:1}.health-detail div{gap:20px}.canon-callout{padding:19px}}

.health-icon{font-weight:800;color:var(--ink);min-width:8px;text-align:center}

.translation-references { padding: 12px 0; font-size: 13px; }
.translation-references p { margin: 0 0 8px; }
.translation-references button { min-height: 44px; }
</style>
