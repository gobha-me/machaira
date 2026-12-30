<script setup lang="ts">
import { localProviderEndpoint } from '@machaira/scripture'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { READER_LINE_HEIGHTS, READER_LINE_WIDTHS, type ReaderPreferences, type ReadingMode } from '@machaira/scripture'
import { useSettings } from '../stores/settings'
import { useReadingPlan } from '../stores/readingPlan'
import { useReader } from '../stores/reader'
import { useLibrary } from '../stores/library'
import { useNotes } from '../stores/notes'
import { useAuth } from '../stores/auth'
import { useAiProvider } from '../stores/aiProvider'
import { useUi } from '../stores/ui'
import { useSemanticIndex } from '../stores/semanticIndex'
import { useTtsProvider } from '../stores/ttsProvider'
import { useReadAloud } from '../composables/useReadAloud'
import { useSttProvider } from '../stores/sttProvider'
import { ACCENTS, ACCENT_NAMES, accentPaint, REDUCE_MOTION_OPTIONS, THEMES } from '../theme'
import {
  exportAll,
  legacyImportComplete,
  legacyPersonalData,
  markLegacyImportComplete
} from '../services/db'
import {
  api,
  ApiError,
  type AiProviderConfig,
  type AiProviderKind,
  type DiscoveredModel,
  type DiscoveryProvider,
  type DiscoveryTarget,
  type DeploymentProviderCapability,
  type DeploymentProviderDescriptor,
  type DeploymentProviderMap,
  type EmbeddingProviderKind,
  type Highlight,
  type Note,
  type SttEndpointInput,
  type SttProviderKind,
  type SttTier,
  type TtsCacheUsage,
  type TtsEndpointInput,
  type TtsProviderKind,
  type TtsTier
} from '../services/api'
import Toggle from '../components/ui/Toggle.vue'
import SimpleModeSwitch from '../components/ui/SimpleModeSwitch.vue'
import ReaderFontPicker from '../components/ui/ReaderFontPicker.vue'
import DiscoveryCombobox from '../components/ui/DiscoveryCombobox.vue'
import ModalDialog from '../components/ui/ModalDialog.vue'
import ProviderSecretInput from '../components/ui/ProviderSecretInput.vue'
import type { DiscoveryChoice } from '../components/ui/discoveryChoices'
import AccountSettings from '../components/AccountSettings.vue'
import {
  providerDefaults,
  providerReadiness,
  providerTitle
} from '../utils/deploymentProviders'
import { storageSize } from '../utils/storageSize'

const ui = useUi()
const semanticSection = ref<HTMLElement | null>(null)
type SettingsTab = 'preferences' | 'administration'
const activeTab = ref<SettingsTab>('preferences')
const preferencesTab = ref<HTMLButtonElement | null>(null)
const administrationTab = ref<HTMLButtonElement | null>(null)
const studyPartnerAdminSection = ref<HTMLElement | null>(null)
const studyPartnerSection = ref<HTMLElement | null>(null)
const settings = useSettings()
const selectedAccent = computed(() => settings.effectiveAccent.toUpperCase())
const readingPlan = useReadingPlan()
const reader = useReader()
const library = useLibrary()
const notes = useNotes()
const auth = useAuth()
const aiProvider = useAiProvider()
const semanticIndex = useSemanticIndex()
const ttsProvider = useTtsProvider()
const sttProvider = useSttProvider()
const {
  supported: voiceTestSupported,
  active: voiceTestActive,
  preparing: voiceTestPreparing,
  needsAudioGesture: voiceTestNeedsGesture,
  completed: voiceTestComplete,
  error: voiceTestError,
  start: testVoice,
  stop: stopVoiceTest,
  recoverAudio: recoverVoiceTest
} = useReadAloud({
  verses: () => [{ n: 1, text: 'In the beginning God created the heaven and the earth.' }],
  startVerse: () => null,
  browserVoice: () => settings.browserVoiceURI ?? null
})
watch(() => ttsProvider.ready, ready => { if (!ready) stopVoiceTest() })
const exporting = ref(false)
const importing = ref(false)
const importDone = ref(false)
const importMessage = ref('')
const legacyNotes = ref<Note[]>([])
const legacyHighlights = ref<Highlight[]>([])
const providerKind = ref<AiProviderKind>(aiProvider.provider?.kind ?? 'openai-compatible')
const providerBaseUrl = ref(aiProvider.provider?.baseUrl ?? 'https://api.openai.com/v1')
const providerModel = ref(aiProvider.provider?.model ?? '')
const providerApiKey = ref('')
const providerMessage = ref('')
const embeddingKind = ref<EmbeddingProviderKind>(semanticIndex.provider?.kind ?? 'openai-compatible')
const embeddingBaseUrl = ref(semanticIndex.provider?.baseUrl ?? 'https://api.openai.com/v1')
const embeddingModel = ref(semanticIndex.provider?.model ?? '')
const embeddingBatchSize = ref(semanticIndex.provider?.batchSize ?? 32)
const embeddingApiKey = ref('')
const embeddingMessage = ref('')
let embeddingEdited = false
let embeddingInitialized = false
const browserTtsPriority = ref(priorityOf('browser'))
const localTtsPriority = ref(priorityOf('local'))
const cloudTtsPriority = ref(priorityOf('cloud'))
const localTtsBaseUrl = ref(ttsProvider.config.local?.baseUrl ?? 'http://127.0.0.1:8880/v1')
const localTtsModel = ref(ttsProvider.config.local?.model ?? 'kokoro')
const localTtsVoice = ref(ttsProvider.config.local?.voice ?? 'af_heart')
const localTtsApiKey = ref('')
const localTtsRemoved = ref(false)
const cloudTtsProvider = ref<TtsProviderKind>(ttsProvider.config.cloud?.provider ?? 'venice')
const cloudTtsBaseUrl = ref(ttsProvider.config.cloud?.baseUrl ?? 'https://api.venice.ai/api/v1')
const cloudTtsModel = ref(ttsProvider.config.cloud?.model ?? 'tts-kokoro')
const cloudTtsVoice = ref(ttsProvider.config.cloud?.voice ?? 'af_sky')
const cloudTtsApiKey = ref('')
const cloudTtsRemoved = ref(false)
const remoteAudioCacheSize = ref(ttsProvider.config.remoteAudioCacheSize)
const preferredTtsVoice = ref(ttsProvider.config.voices?.selected ?? '')
const localTtsProviderVersion = ref(ttsProvider.config.localProviderVersion)
const ttsMessage = ref('')
const browserSttPriority = ref(sttPriorityOf('browser'))
const localSttPriority = ref(sttPriorityOf('local'))
const cloudSttPriority = ref(sttPriorityOf('cloud'))
const localSttBaseUrl = ref(sttProvider.config.local?.baseUrl ?? 'http://127.0.0.1:8000/v1')
const localSttModel = ref(sttProvider.config.local?.model ?? 'Systran/faster-whisper-small')
const localSttApiKey = ref('')
const localSttRemoved = ref(false)
const cloudSttProvider = ref<SttProviderKind>(sttProvider.config.cloud?.provider ?? 'venice')
const cloudSttBaseUrl = ref(sttProvider.config.cloud?.baseUrl ?? 'https://api.venice.ai/api/v1')
const cloudSttModel = ref(sttProvider.config.cloud?.model ?? 'nvidia/parakeet-tdt-0.6b-v3')
const cloudSttApiKey = ref('')
const cloudSttRemoved = ref(false)
const sttMessage = ref('')
const deploymentProviders = ref<DeploymentProviderMap>({})
const deploymentProviderError = ref('')

type StorageClearTarget = { module?: string }
type StorageConfirmation = StorageClearTarget & { bytes: number; size: string; translationCount: number }
const storageHeading = ref<HTMLElement | null>(null)
const storageUsage = ref<TtsCacheUsage>()
const storageActivity = ref<'loading' | 'clearing'>()
const storageConfirmation = ref<StorageConfirmation>()
const storageError = ref('')
const storageStatus = ref('')
let storageRequest: AbortController | undefined
const hasStoredAudio = computed(() => (storageUsage.value?.totalBytes ?? 0) > 0 || !!storageUsage.value?.voices.length)

function hasStorageTarget({ module }: StorageClearTarget): boolean {
  return module === undefined ? hasStoredAudio.value : !!storageUsage.value?.translations.some(row => row.module === module)
}

function canClearStorage(target: StorageClearTarget): boolean {
  return auth.isAdmin && activeTab.value === 'administration' && !storageActivity.value && hasStorageTarget(target)
}

function confirmStorageClear(event: MouseEvent, target: StorageClearTarget): void {
  const usage = storageUsage.value
  if (!usage || !canClearStorage(target) || storageConfirmation.value) return
  const { module } = target
  const bytes = module === undefined
    ? usage.totalBytes
    : usage.translations.find(row => row.module === module)?.reclaimableBytes
  if (bytes === undefined) return
  // Safari can leave focus on the previous element after a button click.
  if (event.currentTarget instanceof HTMLButtonElement) event.currentTarget.focus()
  storageConfirmation.value = { ...target, bytes, size: storageSize(bytes), translationCount: usage.translations.length }
}

async function readStorage(signal: AbortSignal): Promise<void> {
  try {
    const usage = await api.ttsCacheUsage(signal)
    if (!signal.aborted) storageUsage.value = usage
  } catch {
    if (signal.aborted) return
    storageUsage.value = undefined
    if (!storageError.value) storageError.value = 'Could not read speech cache size.'
  }
}

function retryStorage(): void {
  storageHeading.value?.focus()
  void updateStorage()
}

async function updateStorage(target?: StorageConfirmation): Promise<void> {
  if (!auth.isAdmin || activeTab.value !== 'administration' || storageActivity.value) return
  if (target && !canClearStorage(target)) return
  const request = new AbortController()
  storageRequest = request
  const { signal } = request
  storageActivity.value = target ? 'clearing' : 'loading'
  storageConfirmation.value = undefined
  storageError.value = ''
  storageStatus.value = ''
  try {
    if (!target) {
      await readStorage(signal)
      return
    }
    void nextTick(() => {
      if (!signal.aborted && activeTab.value === 'administration') storageHeading.value?.focus()
    })
    const usage = await api.clearTtsCache(target.module, signal, target.bytes)
    if (signal.aborted) return
    storageUsage.value = usage
    storageStatus.value = target.module ? `${target.module} audio cleared.` : 'Speech cache cleared.'
  } catch (error) {
    if (signal.aborted) return
    const confirmation = error instanceof ApiError ? error.cacheConfirmation : undefined
    const readback = error instanceof ApiError ? error.body.usage ?? undefined : undefined
    if (target && typeof confirmation === 'number' && readback) {
      storageUsage.value = readback
      if (!hasStorageTarget(target)) {
        storageStatus.value = target.module ? `No cached audio remains for ${target.module}.` : 'No cached audio remains.'
      } else if (activeTab.value === 'administration') {
        storageConfirmation.value = {
          module: target.module, bytes: confirmation, size: storageSize(confirmation),
          translationCount: readback.translations.length
        }
      }
      return
    }
    storageError.value = confirmation === 'unknown' ? 'Could not read speech cache size.'
      : error instanceof ApiError ? error.message : 'Could not confirm the speech cache was cleared.'
    storageUsage.value = readback
    // Without a readback, the old snapshot cannot tell us what the DELETE changed.
    if (!storageUsage.value) await readStorage(signal)
  } finally {
    if (storageRequest === request) {
      storageRequest = undefined
      storageActivity.value = undefined
    }
  }
}

watch([() => auth.isAdmin ? auth.user?.id : undefined, activeTab], ([adminId, tab], [previousId]) => {
  if (adminId !== previousId) {
    storageRequest?.abort()
    storageRequest = undefined
    storageUsage.value = undefined
    storageActivity.value = undefined
    storageError.value = ''
    storageStatus.value = ''
  }
  storageConfirmation.value = undefined
  if (adminId && tab === 'administration') void updateStorage()
}, { flush: 'sync' })
onBeforeUnmount(() => storageRequest?.abort())

interface DiscoveryUiState {
  models: DiscoveredModel[]
  voices: { id: string; name: string }[]
  voiceModel: string
  loaded: boolean
  loading: boolean
  error: string
  cached: boolean
  truncated: boolean
  requestId: number
}

function emptyDiscovery(): DiscoveryUiState {
  return {
    models: [], voices: [], voiceModel: '', loaded: false, loading: false,
    error: '', cached: false, truncated: false, requestId: 0
  }
}

const discovery = reactive<Record<DiscoveryTarget, DiscoveryUiState>>({
  chat: emptyDiscovery(),
  embedding: emptyDiscovery(),
  'tts-local': emptyDiscovery(),
  'tts-cloud': emptyDiscovery(),
  'stt-local': emptyDiscovery(),
  'stt-cloud': emptyDiscovery()
})
const embeddingBatchSizeValid = computed(() => Number.isSafeInteger(embeddingBatchSize.value)
  && embeddingBatchSize.value >= 1 && embeddingBatchSize.value <= 64)
const visibleDefaultModule = computed(() =>
  reader.installedBibles.some(module => module.name === settings.defaultModuleName) ? settings.defaultModuleName ?? '' : '')
const automaticModuleLabel = computed(() => {
  const bibles = reader.installedBibles
  // Match the reader's fresh-start fallback for an unset default.
  const module = bibles.find((item) => item.name.toUpperCase() === 'WEB') ?? bibles[0]
  return module ? `Automatic (${module.label})` : 'Automatic'
})
const defaultModuleLabel = computed(() => {
  const module = reader.installedBibles.find((item) => item.name === settings.defaultModuleName)
  return module ? `${module.label} — ${module.description}` : automaticModuleLabel.value
})

const PROVIDER_DEFAULTS: Record<AiProviderKind, string> = {
  'openai-compatible': 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  local: 'http://127.0.0.1:11434/v1'
}

const EMBEDDING_DEFAULTS: Record<EmbeddingProviderKind, string> = {
  'openai-compatible': 'https://api.openai.com/v1',
  local: 'http://127.0.0.1:11434/v1'
}

function priorityOf(tier: TtsTier): number {
  const index = ttsProvider.config.order.indexOf(tier)
  return index < 0 ? 0 : index + 1
}

const enabledTtsProviders = computed(() => ttsProvider.config.enabledProviders ?? ['browser'])
const ttsVoiceOptions = computed(() => {
  const local = ttsProvider.config.local
  if (auth.isAdmin && (!local || localTtsRemoved.value || local.baseUrl !== localTtsBaseUrl.value.trim()
    || local.model !== localTtsModel.value.trim() || local.voice !== localTtsVoice.value.trim())) return undefined
  return ttsProvider.config.voices
})
watch(() => ttsProvider.config, () => {
  preferredTtsVoice.value = ttsProvider.config.voices?.selected ?? ''
  localTtsProviderVersion.value = ttsProvider.config.localProviderVersion
  browserTtsPriority.value = priorityOf('browser')
  localTtsPriority.value = priorityOf('local')
  cloudTtsPriority.value = priorityOf('cloud')
  remoteAudioCacheSize.value = ttsProvider.config.remoteAudioCacheSize
  const { local, cloud } = ttsProvider.config
  if (auth.isAdmin && local) {
    localTtsBaseUrl.value = local.baseUrl
    localTtsModel.value = local.model
    localTtsVoice.value = local.voice
  }
  if (auth.isAdmin && cloud) {
    cloudTtsProvider.value = cloud.provider
    cloudTtsBaseUrl.value = cloud.baseUrl
    cloudTtsModel.value = cloud.model
    cloudTtsVoice.value = cloud.voice
  }
})

const ttsOrder = computed<TtsTier[]>(() => {
  const entries: { tier: TtsTier; priority: number }[] = [
    { tier: 'browser', priority: browserTtsPriority.value },
    { tier: 'local', priority: localTtsPriority.value },
    { tier: 'cloud', priority: cloudTtsPriority.value }
  ]
  return entries.filter((entry) => entry.priority > 0)
    .sort((a, b) => a.priority - b.priority)
    .map((entry) => entry.tier)
})

const ttsOrderValid = computed(() => {
  const enabled = [browserTtsPriority.value, localTtsPriority.value, cloudTtsPriority.value]
    .filter((priority) => priority > 0)
    .sort((a, b) => a - b)
  return new Set(enabled).size === enabled.length
    && enabled.every((priority, index) => priority === index + 1)
})

const localTtsComplete = computed(() => !!(
  localTtsBaseUrl.value.trim() && localTtsModel.value.trim() && localTtsVoice.value.trim()
))
const cloudTtsComplete = computed(() => !!(
  cloudTtsBaseUrl.value.trim() && cloudTtsModel.value.trim() && cloudTtsVoice.value.trim()
))
const cloudTtsKeyReady = computed(() => cloudTtsRemoved.value
  || (cloudTtsPriority.value === 0
    && !ttsProvider.config.cloud
    && !cloudTtsApiKey.value.trim())
  || !!cloudTtsApiKey.value.trim()
  || (ttsProvider.config.cloud?.hasApiKey === true
    && ttsProvider.config.cloud.provider === cloudTtsProvider.value
    && ttsProvider.config.cloud.baseUrl === cloudTtsBaseUrl.value.trim()))
const ttsReadyToSave = computed(() => ttsOrderValid.value
  && (auth.isAdmin
    ? (localTtsPriority.value === 0 || localTtsComplete.value)
      && (cloudTtsPriority.value === 0 || cloudTtsComplete.value)
      && cloudTtsKeyReady.value
    : ttsProvider.ready)
  && Number.isSafeInteger(remoteAudioCacheSize.value)
  && remoteAudioCacheSize.value >= 3
  && remoteAudioCacheSize.value <= 8)

function sttPriorityOf(tier: SttTier): number {
  const index = sttProvider.config.order.indexOf(tier)
  return index < 0 ? 0 : index + 1
}

const sttOrder = computed<SttTier[]>(() => {
  const entries: { tier: SttTier; priority: number }[] = [
    { tier: 'browser', priority: browserSttPriority.value },
    { tier: 'local', priority: localSttPriority.value },
    { tier: 'cloud', priority: cloudSttPriority.value }
  ]
  return entries.filter((entry) => entry.priority > 0)
    .sort((a, b) => a.priority - b.priority)
    .map((entry) => entry.tier)
})

const sttOrderValid = computed(() => {
  const enabled = [browserSttPriority.value, localSttPriority.value, cloudSttPriority.value]
    .filter((priority) => priority > 0)
    .sort((a, b) => a - b)
  return new Set(enabled).size === enabled.length
    && enabled.every((priority, index) => priority === index + 1)
})
const localSttComplete = computed(() => !!(localSttBaseUrl.value.trim() && localSttModel.value.trim()))
const cloudSttComplete = computed(() => !!(cloudSttBaseUrl.value.trim() && cloudSttModel.value.trim()))
const cloudSttKeyReady = computed(() => cloudSttRemoved.value
  || (cloudSttPriority.value === 0
    && !sttProvider.config.cloud
    && !cloudSttApiKey.value.trim())
  || !!cloudSttApiKey.value.trim()
  || (sttProvider.config.cloud?.hasApiKey === true
    && sttProvider.config.cloud.provider === cloudSttProvider.value
    && sttProvider.config.cloud.baseUrl === cloudSttBaseUrl.value.trim()))
const sttReadyToSave = computed(() => sttOrderValid.value
  && (localSttPriority.value === 0 || localSttComplete.value)
  && (cloudSttPriority.value === 0 || cloudSttComplete.value)
  && cloudSttKeyReady.value)

function handleSettingsTabKey(event: KeyboardEvent): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  if (!auth.isAdmin) return
  if (event.key === 'Home') activeTab.value = 'preferences'
  else if (event.key === 'End') activeTab.value = 'administration'
  else activeTab.value = activeTab.value === 'preferences' ? 'administration' : 'preferences'
  const tab = activeTab.value === 'preferences' ? preferencesTab : administrationTab
  tab.value?.focus()
}

watch(() => auth.isAdmin, (admin) => {
  if (admin) return
  activeTab.value = 'preferences'
  providerApiKey.value = ''
  embeddingApiKey.value = ''
  clearDiscovery('chat')
  clearDiscovery('embedding')
})

watch(() => aiProvider.provider, (provider) => {
  if (!auth.isAdmin || !provider) return
  providerKind.value = provider.kind
  providerBaseUrl.value = provider.baseUrl
  providerModel.value = provider.model
})

watch(
  () => [semanticIndex.provider, semanticIndex.providerLoaded, semanticIndex.loading,
    semanticIndex.error, deploymentProviders.value.embeddings],
  () => {
    if (!auth.isAdmin || embeddingEdited || embeddingInitialized || !semanticIndex.providerLoaded
      || semanticIndex.loading || semanticIndex.error) return

    const provider = semanticIndex.provider
    if (provider) {
      embeddingInitialized = true
      if (embeddingKind.value !== provider.kind || embeddingBaseUrl.value !== provider.baseUrl) {
        clearDiscovery('embedding')
      }
      embeddingKind.value = provider.kind
      embeddingBaseUrl.value = provider.baseUrl
      embeddingModel.value = provider.model
      embeddingBatchSize.value = provider.batchSize
    } else if (deploymentProviders.value.embeddings) {
      embeddingInitialized = true
      applyDeploymentProvider('embeddings', false)
    }
  }
)

async function revealSettingsSection() {
  const requested = ui.settingsSection
  if (!requested) return
  activeTab.value = auth.isAdmin ? 'administration' : 'preferences'
  await nextTick()
  // This may also be requested while Settings is already mounted.
  if (ui.settingsSection !== requested) return
  const target = requested === 'semantic-search'
    ? semanticSection.value
    : auth.isAdmin ? studyPartnerAdminSection.value : studyPartnerSection.value
  if (!target) return
  target.scrollIntoView?.({ block: 'start' })
  target.focus({ preventScroll: true })
  ui.settingsSection = null
}
watch(() => ui.settingsSection, () => { void revealSettingsSection() }, { flush: 'post' })

onMounted(async () => {
  if (auth.user) void semanticIndex.load().catch(() => undefined)
  void revealSettingsSection()
  if (auth.isAdmin) {
    try {
      deploymentProviders.value = await api.deploymentProviders()
      prefillDeploymentProviders()
    } catch (error) {
      deploymentProviderError.value = (error as Error).message
    }
  }
  const legacy = await legacyPersonalData()
  legacyNotes.value = legacy.notes
  legacyHighlights.value = legacy.highlights
  if (auth.user) importDone.value = legacyImportComplete(auth.user.id)
})

function applyDeploymentProvider(
  capability: DeploymentProviderCapability,
  announce = true
): void {
  const provider = deploymentProviders.value[capability]
  const defaults = providerDefaults(deploymentProviders.value, capability)
  if (!provider || !defaults) return
  if (capability === 'embeddings') {
    if (announce) embeddingEdited = true
    embeddingKind.value = 'local'
    embeddingBaseUrl.value = defaults.baseUrl
    embeddingModel.value = defaults.model
    embeddingBatchSize.value = defaults.batchSize ?? 32
    embeddingApiKey.value = ''
    clearDiscovery('embedding')
    if (announce) embeddingMessage.value = `${providerTitle(provider)} selected · save to use it`
  } else if (capability === 'tts') {
    localTtsBaseUrl.value = defaults.baseUrl
    localTtsModel.value = defaults.model
    localTtsVoice.value = defaults.voice ?? ''
    localTtsApiKey.value = ''
    localTtsRemoved.value = false
    clearDiscovery('tts-local')
    if (announce) ttsMessage.value = `${providerTitle(provider)} selected · choose its priority and save`
  } else {
    localSttBaseUrl.value = defaults.baseUrl
    localSttModel.value = defaults.model
    localSttApiKey.value = ''
    localSttRemoved.value = false
    clearDiscovery('stt-local')
    if (announce) sttMessage.value = `${providerTitle(provider)} selected · choose its priority and save`
  }
}

function prefillDeploymentProviders(): void {
  if (!ttsProvider.config.local) applyDeploymentProvider('tts', false)
  if (!sttProvider.config.local) applyDeploymentProvider('stt', false)
}

function deploymentProviderDetail(provider: DeploymentProviderDescriptor): string {
  const values = [provider.model, provider.voice, providerReadiness(provider)]
  return values.filter(Boolean).join(' · ')
}

function resetPlan() {
  if (window.confirm('Reset reading-plan progress? This restarts the plan from today.')) {
    readingPlan.reset()
  }
}

// Export only complete snapshots: both the notes and the highlights of this account must have loaded.
const exportReady = computed(() => !importing.value
  && notes.loaded && !notes.loading && !notes.loadError && reader.highlightsLoaded && !reader.highlightsLoading)
const notesLoadError = computed(() => (!notes.loading ? notes.loadError : null))
const highlightsLoadError = computed(() => (
  !reader.highlightsLoaded && !reader.highlightsLoading ? reader.highlightsLoadError : null
))
const exportLoadFailed = computed(() => !exportReady.value
  && !importing.value && !notes.loading && !reader.highlightsLoading
  && (notesLoadError.value !== null || highlightsLoadError.value !== null))
const exportLoadMessage = computed(() => {
  const failed = [
    notesLoadError.value !== null ? 'notes' : null,
    highlightsLoadError.value !== null ? 'highlights' : null
  ].filter(Boolean).join(' and ')
  return `Couldn’t load your ${failed}: ${notesLoadError.value ?? highlightsLoadError.value}`
})

async function retryExportData() {
  await Promise.allSettled([
    notes.loaded && !notes.loadError ? null : notes.load(),
    reader.highlightsLoaded || reader.highlightsLoading ? null : reader.loadHighlights()
  ])
}

async function doExport() {
  if (!exportReady.value || exporting.value) return
  exporting.value = true
  try {
    const highlights = Object.entries(reader.highlights).map(([key, color]) => ({ key, color }))
    const { markdown, json } = await exportAll(notes.list, highlights)
    download('sword-journal.md', markdown, 'text/markdown')
    download('sword-journal.json', json, 'application/json')
  } finally {
    exporting.value = false
  }
}

async function importLegacyData() {
  const user = auth.user
  if (!user || importing.value || importDone.value) return
  const noteCount = legacyNotes.value.length
  const highlightCount = legacyHighlights.value.length
  const confirmed = window.confirm(
    `Import ${noteCount} browser note${noteCount === 1 ? '' : 's'} and `
      + `${highlightCount} highlight${highlightCount === 1 ? '' : 's'} into ${user.username}? `
      + 'Existing server records will not be overwritten.'
  )
  if (!confirmed) return
  importing.value = true
  importMessage.value = ''
  try {
    const result = await api.importPersonalData(legacyNotes.value, legacyHighlights.value)
    if (auth.user?.id !== user.id) return
    const refresh = Promise.allSettled([
      notes.load({ refresh: true }),
      reader.loadHighlights({ refresh: true })
    ])
    markLegacyImportComplete(user.id)
    importDone.value = true
    importMessage.value = `Imported ${result.notesImported} notes and ${result.highlightsImported} highlights`
    await refresh
  } catch (error) {
    importMessage.value = `Import failed: ${(error as Error).message}`
  } finally {
    importing.value = false
  }
}

function inCompare(name: string): boolean {
  if (name === reader.effectiveDefaultModule) return true // default translation is always compared
  const s = settings.compareModuleNames
  return s === null ? true : s.includes(name) // null = all installed
}

function toggleCompare(name: string) {
  const current = settings.compareModuleNames ?? library.installedModules
    .filter((module) => module.kind === 'scripture')
    .map((module) => module.name)
  settings.setCompareModules(
    current.includes(name) ? current.filter((n) => n !== name) : [...current, name]
  )
}

function download(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function clearDiscovery(target: DiscoveryTarget): void {
  const requestId = discovery[target].requestId + 1
  Object.assign(discovery[target], emptyDiscovery(), { requestId })
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${bytes.toLocaleString()} bytes`
}

function modelMeta(model: DiscoveredModel): string | undefined {
  const values = [
    model.owner,
    model.contextTokens ? `${model.contextTokens.toLocaleString()} context` : undefined,
    model.privacy,
    model.parameterSize,
    model.quantization,
    model.sizeBytes ? formatSize(model.sizeBytes) : undefined,
    model.deprecatedAt ? `retires ${model.deprecatedAt}` : undefined
  ].filter((value): value is string => !!value)
  return values.length ? values.join(' · ') : undefined
}

function modelChoices(target: DiscoveryTarget): DiscoveryChoice[] {
  return discovery[target].models.map((model) => ({
    id: model.id,
    name: model.name,
    meta: modelMeta(model),
    compatibility: model.compatibility
  }))
}

function voiceChoices(target: 'tts-local' | 'tts-cloud'): DiscoveryChoice[] {
  return discovery[target].voices.map((voice) => ({
    ...voice,
    compatibility: 'confirmed' as const
  }))
}

function voiceDiscoveryMessage(target: 'tts-local' | 'tts-cloud'): string {
  if (target === 'tts-local' || cloudTtsProvider.value !== 'venice') {
    return 'This provider does not publish a voice catalog here. Enter a voice ID manually.'
  }
  const state = discovery[target]
  if (!state.loaded) return 'Load models to discover voices, or enter a voice ID manually.'
  if (state.loading) return 'Loading voices for this model…'
  if (state.voiceModel !== cloudTtsModel.value.trim()) {
    return 'Press Enter or load models to discover voices for this model.'
  }
  if (!state.voices.length) return 'This model did not report any voices. Enter a voice ID manually.'
  return 'Type to search provider voices by name or ID.'
}

async function loadDiscovery(
  target: DiscoveryTarget,
  provider: DiscoveryProvider,
  baseUrl: string,
  apiKey: string,
  model?: string,
  refresh = false
): Promise<string | null> {
  const state = discovery[target]
  const requestedModel = model?.trim() ?? ''
  const requestId = state.requestId + 1
  state.requestId = requestId
  state.loading = true
  state.error = ''
  try {
    const result = await api.discoverProvider({
      target,
      provider,
      baseUrl,
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(model?.trim() ? { model: model.trim() } : {}),
      ...(refresh ? { refresh: true } : {})
    })
    if (state.requestId !== requestId) return null
    if (target === 'tts-local' && localTtsModel.value.trim() !== requestedModel) return null
    if (target === 'tts-cloud' && cloudTtsModel.value.trim() !== requestedModel) return null
    state.models = result.models
    state.voices = result.voices
    state.voiceModel = requestedModel
    state.loaded = true
    state.cached = result.cached
    state.truncated = result.truncated
    if (!result.models.length) return 'No models returned; enter an ID manually'
    const suffix = [result.cached ? 'cached' : '', result.truncated ? 'first 500 shown' : '']
      .filter(Boolean).join(' · ')
    return `Loaded ${result.models.length} model${result.models.length === 1 ? '' : 's'}${suffix ? ` · ${suffix}` : ''}`
  } catch (error) {
    if (state.requestId !== requestId) return null
    state.error = (error as Error).message
    return state.error
  } finally {
    if (state.requestId === requestId) state.loading = false
  }
}

async function loadChatModels(): Promise<void> {
  const message = await loadDiscovery(
    'chat', providerKind.value, providerBaseUrl.value, providerApiKey.value,
    undefined, discovery.chat.loaded
  )
  if (message !== null) providerMessage.value = message
}

async function loadEmbeddingModels(): Promise<void> {
  const message = await loadDiscovery(
    'embedding', embeddingKind.value, embeddingBaseUrl.value, embeddingApiKey.value,
    undefined, discovery.embedding.loaded
  )
  if (message !== null) embeddingMessage.value = message
}

async function loadTtsModels(tier: 'local' | 'cloud', model?: string, refresh?: boolean): Promise<void> {
  const target = `tts-${tier}` as const
  const message = await loadDiscovery(
    target,
    tier === 'local' ? 'openai-compatible' : cloudTtsProvider.value,
    tier === 'local' ? localTtsBaseUrl.value : cloudTtsBaseUrl.value,
    tier === 'local' ? localTtsApiKey.value : cloudTtsApiKey.value,
    model ?? (tier === 'local' ? localTtsModel.value : cloudTtsModel.value),
    refresh ?? discovery[target].loaded
  )
  if (message !== null) ttsMessage.value = message
}

async function selectTtsModel(tier: 'local' | 'cloud', model: string): Promise<void> {
  if (tier === 'local') localTtsModel.value = model
  else cloudTtsModel.value = model
  const state = discovery[`tts-${tier}`]
  if (tier === 'cloud' && cloudTtsProvider.value === 'venice' && state.loaded && model.trim()) {
    await loadTtsModels(tier, model, false)
  }
}

function updateTtsModel(tier: 'local' | 'cloud', model: string): void {
  if (tier === 'local') localTtsModel.value = model
  else cloudTtsModel.value = model
  const state = discovery[`tts-${tier}`]
  if (state.voiceModel !== model.trim()) {
    state.requestId += 1
    state.loading = false
    state.error = ''
    state.voices = []
    state.voiceModel = ''
  }
}

async function loadSttModels(tier: 'local' | 'cloud'): Promise<void> {
  const message = await loadDiscovery(
    `stt-${tier}`,
    tier === 'local' ? 'openai-compatible' : cloudSttProvider.value,
    tier === 'local' ? localSttBaseUrl.value : cloudSttBaseUrl.value,
    tier === 'local' ? localSttApiKey.value : cloudSttApiKey.value,
    undefined, discovery[`stt-${tier}`].loaded
  )
  if (message !== null) sttMessage.value = message
}

function resetProviderEndpoint(): void {
  providerBaseUrl.value = PROVIDER_DEFAULTS[providerKind.value]
  providerApiKey.value = ''
  providerMessage.value = ''
  clearDiscovery('chat')
}

function providerKeyHint(saved: AiProviderConfig | null, kind: AiProviderKind, baseUrl: string): string {
  if (kind === 'local') {
    if (!saved?.hasApiKey) return 'Optional for a local endpoint'
    const endpoint = localProviderEndpoint(baseUrl)
    if (saved.kind !== kind || (endpoint !== null && endpoint !== localProviderEndpoint(saved.baseUrl))) {
      return 'Saving this local endpoint with a blank API key will remove the saved key. Enter a replacement if needed.'
    }
  }
  return saved?.hasApiKey && saved.kind === kind
    ? 'Encrypted key stored. Leave blank to keep it.'
    : 'Stored encrypted on the server'
}

function chatProviderKeyHint(): string {
  const saved = aiProvider.provider
  const baseUrl = providerBaseUrl.value.trim().replace(/\/+$/, '')
  if (saved?.hasApiKey && providerKind.value !== 'local'
    && (saved.kind !== providerKind.value || saved.baseUrl !== baseUrl)) {
    return 'Enter a replacement key to save a different provider or endpoint.'
  }
  return providerKeyHint(saved, providerKind.value, providerBaseUrl.value)
}

async function saveProvider(): Promise<void> {
  providerMessage.value = ''
  try {
    await aiProvider.save({
      kind: providerKind.value,
      baseUrl: providerBaseUrl.value,
      model: providerModel.value,
      ...(providerApiKey.value.trim() ? { apiKey: providerApiKey.value.trim() } : {})
    })
    providerApiKey.value = ''
    providerMessage.value = 'Provider saved for everyone'
  } catch (error) {
    providerMessage.value = (error as Error).message
  }
}

async function removeProvider(): Promise<void> {
  if (!window.confirm('Disconnect Study Partner for everyone and delete its stored API key?')) return
  providerMessage.value = ''
  try {
    await aiProvider.remove()
    providerKind.value = 'openai-compatible'
    providerBaseUrl.value = PROVIDER_DEFAULTS['openai-compatible']
    providerModel.value = ''
    providerApiKey.value = ''
    clearDiscovery('chat')
    providerMessage.value = 'Provider disconnected'
  } catch (error) {
    providerMessage.value = (error as Error).message
  }
}

function markEmbeddingEdited(invalidateDiscovery = false): void {
  embeddingEdited = true
  if (invalidateDiscovery) clearDiscovery('embedding')
}

function resetEmbeddingEndpoint(): void {
  embeddingEdited = true
  embeddingBaseUrl.value = EMBEDDING_DEFAULTS[embeddingKind.value]
  embeddingApiKey.value = ''
  embeddingMessage.value = ''
  clearDiscovery('embedding')
}

async function saveEmbeddingProvider(): Promise<void> {
  embeddingEdited = true
  embeddingMessage.value = ''
  try {
    await semanticIndex.save({
      kind: embeddingKind.value,
      baseUrl: embeddingBaseUrl.value,
      model: embeddingModel.value,
      batchSize: embeddingBatchSize.value,
      ...(embeddingApiKey.value.trim() ? { apiKey: embeddingApiKey.value.trim() } : {})
    })
    embeddingApiKey.value = ''
    embeddingMessage.value = semanticIndex.status.state === 'stale'
      ? 'Provider saved · rebuild required'
      : 'Embedding provider saved'
  } catch (error) {
    embeddingMessage.value = (error as Error).message
  }
}

async function removeEmbeddingProvider(): Promise<void> {
  if (!window.confirm('Disconnect the shared embedding provider for everyone and delete its stored API key?')) return
  embeddingEdited = true
  embeddingMessage.value = ''
  try {
    await semanticIndex.remove()
    embeddingKind.value = 'openai-compatible'
    embeddingBaseUrl.value = EMBEDDING_DEFAULTS['openai-compatible']
    embeddingModel.value = ''
    embeddingBatchSize.value = 32
    embeddingApiKey.value = ''
    clearDiscovery('embedding')
    embeddingMessage.value = 'Embedding provider disconnected'
  } catch (error) {
    embeddingMessage.value = (error as Error).message
  }
}

function resetCloudTtsEndpoint(): void {
  if (cloudTtsProvider.value === 'venice') {
    cloudTtsBaseUrl.value = 'https://api.venice.ai/api/v1'
    cloudTtsModel.value = 'tts-kokoro'
    cloudTtsVoice.value = 'af_sky'
  } else {
    cloudTtsBaseUrl.value = 'https://api.openai.com/v1'
    cloudTtsModel.value = 'gpt-4o-mini-tts'
    cloudTtsVoice.value = 'alloy'
  }
  cloudTtsApiKey.value = ''
  cloudTtsRemoved.value = false
  ttsMessage.value = ''
  clearDiscovery('tts-cloud')
}

function endpointInput(tier: 'local' | 'cloud'): TtsEndpointInput | null | undefined {
  const local = tier === 'local'
  if (local ? localTtsRemoved.value : cloudTtsRemoved.value) return null
  const saved = ttsProvider.config[tier]
  const apiKey = (local ? localTtsApiKey.value : cloudTtsApiKey.value).trim()
  const complete = local ? localTtsComplete.value : cloudTtsComplete.value
  if (!saved && (!complete || (!apiKey && !ttsOrder.value.includes(tier)))) return undefined
  const provider = local ? 'openai-compatible' : cloudTtsProvider.value
  const baseUrl = (local ? localTtsBaseUrl.value : cloudTtsBaseUrl.value).trim()
  const model = (local ? localTtsModel.value : cloudTtsModel.value).trim()
  const voice = (local ? localTtsVoice.value : cloudTtsVoice.value).trim()
  if (!apiKey && saved?.provider === provider && saved.baseUrl === baseUrl
    && saved.model === model && saved.voice === voice) return undefined
  return { provider, baseUrl, model, voice, ...(apiKey ? { apiKey } : {}) }
}

async function saveTtsConfig(): Promise<void> {
  ttsMessage.value = ''
  try {
    const preferences = {
      order: ttsOrder.value,
      ...(ttsVoiceOptions.value && preferredTtsVoice.value !== (ttsVoiceOptions.value.selected ?? '')
        ? { voice: preferredTtsVoice.value || null } : {}),
      remoteAudioCacheSize: remoteAudioCacheSize.value
    }
    await ttsProvider.save(auth.isAdmin
      ? { ...preferences, local: endpointInput('local'), cloud: endpointInput('cloud') }
      : { ...preferences, localProviderVersion: localTtsProviderVersion.value })
    localTtsApiKey.value = ''
    cloudTtsApiKey.value = ''
    localTtsRemoved.value = false
    cloudTtsRemoved.value = false
    ttsMessage.value = auth.isAdmin ? 'Read-aloud providers saved' : 'Read-aloud preferences saved'
  } catch (error) {
    ttsMessage.value = (error as Error).message
  }
}

function removeLocalTts(): void {
  localTtsPriority.value = 0
  localTtsRemoved.value = true
  localTtsApiKey.value = ''
  clearDiscovery('tts-local')
  ttsMessage.value = 'Save to remove the local provider and its key'
}

function removeCloudTts(): void {
  cloudTtsPriority.value = 0
  cloudTtsRemoved.value = true
  cloudTtsApiKey.value = ''
  clearDiscovery('tts-cloud')
  ttsMessage.value = 'Save to remove the cloud provider and its key'
}

function resetCloudSttEndpoint(): void {
  if (cloudSttProvider.value === 'venice') {
    cloudSttBaseUrl.value = 'https://api.venice.ai/api/v1'
    cloudSttModel.value = 'nvidia/parakeet-tdt-0.6b-v3'
  } else {
    cloudSttBaseUrl.value = 'https://api.openai.com/v1'
    cloudSttModel.value = 'gpt-4o-mini-transcribe'
  }
  cloudSttApiKey.value = ''
  cloudSttRemoved.value = false
  sttMessage.value = ''
  clearDiscovery('stt-cloud')
}

function sttEndpointInput(tier: 'local' | 'cloud'): SttEndpointInput | null {
  if (tier === 'local') {
    if (localSttRemoved.value
      || (localSttPriority.value === 0 && !sttProvider.config.local && !localSttApiKey.value.trim())
      || (!localSttComplete.value && !sttProvider.config.local)) return null
    return {
      provider: 'openai-compatible',
      baseUrl: localSttBaseUrl.value,
      model: localSttModel.value,
      ...(localSttApiKey.value.trim() ? { apiKey: localSttApiKey.value.trim() } : {})
    }
  }
  if (cloudSttRemoved.value
    || (cloudSttPriority.value === 0 && !sttProvider.config.cloud && !cloudSttApiKey.value.trim())
    || (!cloudSttComplete.value && !sttProvider.config.cloud)) return null
  return {
    provider: cloudSttProvider.value,
    baseUrl: cloudSttBaseUrl.value,
    model: cloudSttModel.value,
    ...(cloudSttApiKey.value.trim() ? { apiKey: cloudSttApiKey.value.trim() } : {})
  }
}

async function saveSttConfig(): Promise<void> {
  sttMessage.value = ''
  if (sttOrder.value.includes('cloud') && !sttProvider.config.order.includes('cloud')) {
    const confirmed = window.confirm(
      'Enable cloud voice input? Microphone recordings will be sent to the configured cloud provider '
      + 'when Cloud STT is reached in this saved order.'
    )
    if (!confirmed) return
  }
  try {
    await sttProvider.save({
      order: sttOrder.value,
      local: sttEndpointInput('local'),
      cloud: sttEndpointInput('cloud')
    })
    localSttApiKey.value = ''
    cloudSttApiKey.value = ''
    localSttRemoved.value = false
    cloudSttRemoved.value = false
    sttMessage.value = 'Voice-input providers saved'
  } catch (error) {
    sttMessage.value = (error as Error).message
  }
}

function removeLocalStt(): void {
  localSttPriority.value = 0
  localSttRemoved.value = true
  localSttApiKey.value = ''
  clearDiscovery('stt-local')
  sttMessage.value = 'Save to remove the local provider and its key'
}

function removeCloudStt(): void {
  cloudSttPriority.value = 0
  cloudSttRemoved.value = true
  cloudSttApiKey.value = ''
  clearDiscovery('stt-cloud')
  sttMessage.value = 'Save to remove the cloud provider and its key'
}

async function rebuildSemanticIndex(): Promise<void> {
  if (!window.confirm(
    'Rebuild the shared semantic index? Eligible sources will be sent to the shared embedding '
      + 'provider. External providers may charge for this usage.'
  )) return
  embeddingMessage.value = ''
  try {
    await semanticIndex.rebuild()
    embeddingMessage.value = 'Index rebuild started. You can leave this screen while it runs.'
  } catch (error) {
    embeddingMessage.value = `Rebuild failed: ${(error as Error).message}`
  }
}
async function cancelSemanticIndex(): Promise<void> {
  embeddingMessage.value = ''
  try {
    await semanticIndex.cancel()
  } catch (error) {
    embeddingMessage.value = (error as Error).message
  }
}
</script>

<template>
  <div
    class="scroll"
    :class="{ 'simple-settings': settings.simpleMode }"
  >
    <div class="wrap settings-heading">
      <h1 class="serif">
        Settings
      </h1>
      <div
        role="tablist"
        aria-label="Settings"
      >
        <button
          id="preferences-tab"
          ref="preferencesTab"
          class="pill action settings-tab"
          type="button"
          role="tab"
          :aria-selected="activeTab === 'preferences'"
          :tabindex="activeTab === 'preferences' ? 0 : -1"
          aria-controls="preferences-panel"
          @click="activeTab = 'preferences'"
          @keydown="handleSettingsTabKey"
        >
          Preferences
        </button>
        <button
          v-if="auth.isAdmin"
          id="administration-tab"
          ref="administrationTab"
          class="pill action settings-tab"
          type="button"
          role="tab"
          :aria-selected="activeTab === 'administration'"
          :tabindex="activeTab === 'administration' ? 0 : -1"
          aria-controls="administration-panel"
          @click="activeTab = 'administration'"
          @keydown="handleSettingsTabKey"
        >
          Administration
        </button>
      </div>
    </div>
    <div
      v-show="activeTab === 'preferences'"
      id="preferences-panel"
      class="wrap preferences-panel"
      role="tabpanel"
      aria-labelledby="preferences-tab"
      tabindex="0"
    >
      <p class="provider-group-description">
        Just for you
      </p>

      <div class="card">
        <div class="row">
          <div class="row-text">
            <SimpleModeSwitch
              :model-value="settings.simpleMode"
              @update:model-value="settings.setSimpleMode"
            />
            <p class="simple-description">
              Keep navigation to Read, Listen and Notes, with larger controls and one-tap Today's reading.
              Turn off Simple mode to show all study tools again.
            </p>
          </div>
        </div>
      </div>

      <AccountSettings />

      <!-- Appearance -->
      <div class="section-label">
        Appearance
      </div>
      <div class="card">
        <div class="row bordered theme-row">
          <div class="row-text">
            <div class="row-title">
              Theme
            </div>
            <div class="row-sub">
              Paper for daylight, Ink for evenings, E-ink for black and white, or a gentler tint
            </div>
          </div>
          <div class="spacer" />
          <div class="segmented">
            <button
              v-for="t in THEMES"
              :key="t.id"
              class="seg"
              :class="{ 'eink-choice': t.id === 'eink' }"
              :aria-pressed="settings.theme === t.id"
              :style="{
                background: settings.theme === t.id ? 'var(--accent)' : 'transparent',
                color: settings.theme === t.id ? 'var(--on-accent)' : 'var(--muted)'
              }"
              @click="settings.setTheme(t.id)"
            >
              {{ t.label }}
            </button>
          </div>
        </div>
        <div class="row bordered motion-row">
          <div class="row-text">
            <div
              id="reduce-motion-label"
              class="row-title"
            >
              Reduce motion
            </div>
            <div class="row-sub">
              Stops animations and fades; helps e-ink screens
            </div>
          </div>
          <div class="spacer" />
          <div
            class="segmented"
            role="radiogroup"
            aria-labelledby="reduce-motion-label"
          >
            <button
              v-for="option in REDUCE_MOTION_OPTIONS"
              :key="option.value"
              class="seg"
              role="radio"
              :aria-checked="settings.reduceMotion === option.value"
              :style="{
                background: settings.reduceMotion === option.value ? 'var(--accent)' : 'transparent',
                color: settings.reduceMotion === option.value ? 'var(--on-accent)' : 'var(--muted)'
              }"
              @click="settings.setReduceMotion(option.value)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>
        <div class="row accent-row">
          <div class="row-text">
            <div
              id="accent-label"
              class="row-title"
            >
              Accent
            </div>
            <div class="row-sub">
              Verse numbers, highlights, and actions
            </div>
          </div>
          <div
            v-if="settings.theme === 'eink'"
            class="eink-accents"
            role="group"
            aria-labelledby="accent-label"
          >
            <button
              v-for="color in ACCENTS"
              :key="color"
              type="button"
              :aria-pressed="color === selectedAccent"
              @click="settings.setAccent(color)"
            >
              {{ ACCENT_NAMES[color] }}
              <span
                v-if="color === selectedAccent"
                aria-hidden="true"
              >Selected</span>
            </button>
          </div>
          <div
            v-else
            class="swatches"
            role="group"
            aria-labelledby="accent-label"
          >
            <button
              v-for="color in ACCENTS"
              :key="color"
              type="button"
              class="swatch"
              :aria-pressed="color === selectedAccent"
              @click="settings.setAccent(color)"
            >
              <span
                class="swatch-chip"
                aria-hidden="true"
                :style="{ background: accentPaint(settings.theme, color) }"
              >
                <span
                  v-if="color === selectedAccent"
                  class="swatch-check"
                >✓</span>
              </span>
              <span>{{ ACCENT_NAMES[color] }}</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Reading -->
      <div class="section-label">
        Reading
      </div>
      <div class="card">
        <div class="row bordered">
          <div class="row-text">
            <div class="row-title">
              Dyslexia-friendly
            </div>
            <div class="row-sub">
              Atkinson Hyperlegible, extra spacing, taller lines and Cream tint (keeps Ink and E-ink). Turn off to restore your previous choices, or change any of these settings separately.
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Dyslexia-friendly"
            :model-value="settings.dyslexiaFriendly"
            @update:model-value="settings.setDyslexiaFriendly"
          />
        </div>
        <div class="row bordered">
          <div class="row-text">
            <div class="row-title">
              Scripture text size
            </div>
            <div class="row-sub">
              Applies to the reader and study panes
            </div>
          </div>
          <div class="spacer" />
          <div class="stepper">
            <button
              class="step hover-soft"
              aria-label="Decrease scripture text size"
              @click="settings.bumpTextScale(-0.05)"
            >
              –
            </button>
            <span class="step-val">{{ settings.textScalePct }}</span>
            <button
              class="step hover-soft"
              aria-label="Increase scripture text size"
              @click="settings.bumpTextScale(0.05)"
            >
              +
            </button>
          </div>
        </div>
        <div class="row bordered">
          <div class="row-text">
            <div class="row-title long-title">
              Extra letter &amp; word spacing
            </div>
            <div class="row-sub">
              Easier tracking for tired or dyslexic eyes
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Extra letter and word spacing"
            :model-value="settings.extraSpacing"
            @update:model-value="settings.toggle('extraSpacing')"
          />
        </div>
        <div class="row bordered font-choice-row">
          <div class="row-text">
            <div class="row-title">
              Reader font
            </div>
            <div class="row-sub">
              Applies to scripture and the app interface
            </div>
            <ReaderFontPicker
              :model-value="settings.readerFont ?? null"
              :text-scale="settings.textScale"
              :line-height="settings.lineHeight"
              :extra-spacing="settings.extraSpacing"
              :browser-voice="settings.browserVoiceURI ?? null"
              :tts-config="ttsProvider.ready ? ttsProvider.config : null"
              @update:model-value="settings.setReaderFont"
            />
          </div>
        </div>
        <div class="row bordered reading-select-row">
          <label
            class="row-title"
            for="reader-line-height"
          >Line height</label>
          <div class="spacer" />
          <select
            id="reader-line-height"
            class="setting-select"
            :value="settings.lineHeight"
            @change="settings.setLineHeight(Number(($event.target as HTMLSelectElement).value))"
          >
            <option
              v-for="height in READER_LINE_HEIGHTS"
              :key="height"
              :value="height"
            >
              {{ height }}×
            </option>
          </select>
        </div>
        <div class="row bordered reading-select-row">
          <label
            class="row-title"
            for="reader-line-width"
          >Maximum line width</label>
          <div class="spacer" />
          <select
            id="reader-line-width"
            class="setting-select"
            :value="settings.maxLineWidth"
            @change="settings.setMaxLineWidth(Number(($event.target as HTMLSelectElement).value))"
          >
            <option
              v-for="width in READER_LINE_WIDTHS"
              :key="width"
              :value="width"
            >
              {{ width }} px
            </option>
          </select>
        </div>
        <div class="row bordered reading-select-row">
          <label
            class="row-title"
            for="reader-reading-mode"
          >Reading mode</label>
          <div class="spacer" />
          <select
            id="reader-reading-mode"
            class="setting-select"
            :value="settings.effectiveReadingMode"
            @change="settings.setReadingMode(($event.target as HTMLSelectElement).value as ReadingMode)"
          >
            <option value="scroll">
              Scroll
            </option>
            <option value="pages">
              Pages
            </option>
          </select>
        </div>
        <div class="row bordered reading-select-row">
          <label
            class="row-title"
            for="reader-verse-layout"
          >Verse layout</label>
          <div class="spacer" />
          <select
            id="reader-verse-layout"
            class="setting-select"
            :value="settings.verseLayout"
            @change="settings.setVerseLayout(($event.target as HTMLSelectElement).value as ReaderPreferences['verseLayout'])"
          >
            <option value="paragraph">
              Paragraph
            </option>
            <option value="verse-per-line">
              Verse per line
            </option>
          </select>
        </div>
        <div class="row bordered reading-select-row">
          <div class="row-text">
            <div class="row-title">
              Default translation
            </div>
            <div class="row-sub">
              Opens on a fresh start when no reading position is saved
              <span v-if="settings.defaultModuleName && !visibleDefaultModule">. Your saved default is not visible or installed; automatic selection is in use until you add it or choose another translation.</span>
            </div>
          </div>
          <div class="spacer" />
          <select
            class="setting-select"
            :value="visibleDefaultModule"
            :title="defaultModuleLabel"
            aria-label="Default translation"
            @change="settings.setDefaultModule(($event.target as HTMLSelectElement).value || null)"
          >
            <option value="">
              {{ automaticModuleLabel }}
            </option>
            <option
              v-for="m in reader.installedBibles"
              :key="m.name"
              :value="m.name"
            >
              {{ m.label }} — {{ m.description }}
            </option>
          </select>
        </div>
        <div class="row">
          <div class="row-text">
            <div class="row-title">
              Footnotes
            </div>
            <div class="row-sub">
              Show translators’ notes inline and collected under each chapter
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Footnotes"
            :model-value="settings.showFootnotes"
            @update:model-value="settings.toggle('showFootnotes')"
          />
        </div>
        <div class="row">
          <div class="row-text">
            <div class="row-title">
              Strong’s numbers
            </div>
            <div class="row-sub">
              Tap a word to open its lexicon entry — on tagged translations (e.g. KJVA)
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Strong’s numbers"
            :model-value="settings.showStrongs"
            @update:model-value="settings.toggle('showStrongs')"
          />
        </div>
        <div class="row">
          <div class="row-text">
            <div class="row-title long-title">
              Tap a word for word tools
            </div>
            <div class="row-sub">
              Open word tools with a single tap when tagged words are available
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Tap a word for word tools"
            :model-value="settings.tapWordForTools"
            @update:model-value="settings.toggle('tapWordForTools')"
          />
        </div>
      </div>

      <!-- Compare -->
      <div class="section-label">
        Compare
      </div>
      <div class="card">
        <div class="row bordered">
          <div class="row-text">
            <div class="row-title long-title">
              Translations to compare
            </div>
            <div class="row-sub">
              Which translations appear side-by-side in Compare. Your reading translation is
              always included.
            </div>
          </div>
        </div>
        <div
          v-for="(m, i) in reader.installedBibles"
          :key="m.name"
          class="row"
          :class="{ bordered: i < reader.installedBibles.length - 1 }"
        >
          <div
            class="row-text"
            :title="`${m.name} — ${m.description}`"
          >
            <div class="row-title">
              {{ m.label }}
              <span
                v-if="m.name === reader.effectiveDefaultModule"
                class="badge"
              >Primary</span>
            </div>
            <div class="row-sub">
              {{ m.description }}
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            :label="`Compare ${m.label}`"
            :model-value="inCompare(m.name)"
            :disabled="m.name === reader.effectiveDefaultModule"
            @update:model-value="toggleCompare(m.name)"
          />
        </div>
      </div>

      <!-- Reading plan -->
      <div class="section-label">
        Reading plan
      </div>
      <div class="card">
        <div
          class="row"
          :class="{ bordered: readingPlan.enabled }"
        >
          <div class="row-text">
            <div class="row-title">
              Bible in a year
            </div>
            <div class="row-sub">
              Read Genesis to Revelation over 365 days — adds a Plan tab and a card in Read
            </div>
            <div
              v-if="!readingPlan.loaded"
              class="row-sub"
              role="status"
            >
              {{ readingPlan.loading || !readingPlan.loadError ? 'Restoring reading plan…' : 'Reading plan unavailable. Retry using the warning above.' }}
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Bible in a year"
            :model-value="readingPlan.enabled"
            :disabled="!readingPlan.loaded"
            @update:model-value="readingPlan.toggle()"
          />
        </div>
        <div
          v-if="readingPlan.loaded && readingPlan.enabled"
          class="row"
        >
          <div class="row-text">
            <div class="row-title">
              Progress
            </div>
            <div class="row-sub">
              Day {{ readingPlan.currentDay }} of 365 · {{ readingPlan.chaptersRead }} of
              {{ readingPlan.totalChapters }} chapters read
            </div>
          </div>
          <div class="spacer" />
          <button
            class="pill action hover-line"
            @click="resetPlan"
          >
            Reset
          </button>
        </div>
      </div>

      <!-- Library & data -->
      <div class="section-label">
        Library &amp; data
      </div>
      <div class="card">
        <div
          v-if="legacyNotes.length || legacyHighlights.length"
          class="row bordered"
        >
          <div class="row-text">
            <div class="row-title">
              Legacy browser data
            </div>
            <div class="row-sub">
              {{ legacyNotes.length }} notes and {{ legacyHighlights.length }} highlights found in this browser.
              <template v-if="importMessage">
                {{ importMessage }}.
              </template>
              <template v-else-if="importDone">
                Already imported for {{ auth.user?.username }}.
              </template>
            </div>
          </div>
          <div class="spacer" />
          <button
            class="pill action hover-line"
            :disabled="importing || importDone"
            @click="importLegacyData"
          >
            {{ importing ? 'Importing…' : importDone ? 'Imported' : `Import into ${auth.user?.username}` }}
          </button>
        </div>
        <div class="row">
          <div class="row-text">
            <div class="row-title">
              Export everything
            </div>
            <div class="row-sub">
              Notes and highlights as Markdown + JSON — yours, portable
            </div>
            <div
              v-if="exportLoadFailed"
              class="row-sub"
              role="alert"
            >
              {{ exportLoadMessage }}
            </div>
            <div
              v-else-if="!exportReady"
              class="row-sub"
              role="status"
            >
              Loading your notes and highlights…
            </div>
          </div>
          <div class="spacer" />
          <button
            v-if="exportLoadFailed"
            class="pill action hover-line"
            @click="retryExportData"
          >
            Retry loading
          </button>
          <button
            v-else
            class="pill action hover-line"
            :disabled="exporting || !exportReady"
            @click="doExport"
          >
            {{ exporting ? 'Exporting…' : exportReady ? 'Export' : 'Loading…' }}
          </button>
        </div>
      </div>

      <h2
        v-if="auth.isAdmin"
        class="provider-group-heading serif"
      >
        Advanced providers
      </h2>
      <p
        v-if="auth.isAdmin"
        class="provider-group-description"
      >
        Configure the engines for listening, voice input, study partner and semantic search.
      </p>

      <!-- Listening -->
      <div class="section-label">
        Listening
        <span class="soon">{{ ttsOrder.length ? ttsOrder.join(' → ') : 'disabled' }}</span>
      </div>
      <div class="card">
        <div
          v-if="auth.isAdmin && deploymentProviders.tts"
          class="row bordered deployment-provider-row"
        >
          <div class="row-text">
            <div class="row-title">
              {{ providerTitle(deploymentProviders.tts) }}
              <span class="badge">Deployment default{{ ttsProvider.config.deploymentDefault ? ' · active' : '' }}</span>
              <span
                class="badge"
                :class="`readiness-${deploymentProviders.tts.readiness.state}`"
              >
                {{ deploymentProviders.tts.readiness.state }}
              </span>
            </div>
            <div class="row-sub">
              {{ deploymentProviderDetail(deploymentProviders.tts) }}
            </div>
          </div>
          <div class="spacer" />
          <button
            class="pill action"
            type="button"
            @click="applyDeploymentProvider('tts')"
          >
            Use provider
          </button>
        </div>
        <div
          v-else-if="auth.isAdmin && deploymentProviderError"
          class="row bordered provider-warning"
          role="alert"
        >
          Deployment providers unavailable: {{ deploymentProviderError }}
        </div>
        <div class="row bordered">
          <div class="row-text">
            <div class="row-title">
              Browser voice
            </div>
            <div class="row-sub">
              Uses the browser or operating system speech service when available
            </div>
          </div>
          <div class="spacer" />
          <div class="priority-control">
            <label for="tts-browser-priority">Priority</label>
            <select
              id="tts-browser-priority"
              v-model.number="browserTtsPriority"
              aria-label="Browser voice priority"
              name="tts-browser-priority"
              class="setting-select priority-select"
              autocomplete="off"
            >
              <option :value="0">
                Disabled
              </option>
              <option :value="1">
                First
              </option>
              <option
                v-if="auth.isAdmin || enabledTtsProviders.length > 1"
                :value="2"
              >
                Second
              </option>
              <option
                v-if="auth.isAdmin"
                :value="3"
              >
                Third
              </option>
            </select>
          </div>
        </div>
        <div
          v-if="auth.isAdmin || enabledTtsProviders.includes('local')"
          class="row bordered provider-heading"
        >
          <div class="row-text">
            <div class="row-title">
              Local TTS
            </div>
            <div class="row-sub">
              Uses the server’s enabled local voice provider
            </div>
          </div>
          <div class="spacer" />
          <div class="priority-control">
            <label for="tts-local-priority">Priority</label>
            <select
              id="tts-local-priority"
              v-model.number="localTtsPriority"
              aria-label="Local TTS priority"
              name="tts-local-priority"
              class="setting-select priority-select"
              autocomplete="off"
              @change="localTtsRemoved = false"
            >
              <option :value="0">
                Disabled
              </option>
              <option :value="1">
                First
              </option>
              <option :value="2">
                Second
              </option>
              <option
                v-if="auth.isAdmin"
                :value="3"
              >
                Third
              </option>
            </select>
          </div>
        </div>
        <div
          v-if="auth.isAdmin"
          class="row bordered compact-provider-row"
        >
          <div class="provider-field provider-url-field">
            <label for="tts-local-base-url">Base URL</label>
            <input
              id="tts-local-base-url"
              v-model="localTtsBaseUrl"
              name="tts-local-base-url"
              class="provider-input provider-url"
              type="url"
              autocomplete="off"
              data-1p-ignore="true"
              data-bwignore="true"
              data-lpignore="true"
              @input="clearDiscovery('tts-local')"
            >
          </div>
          <div class="provider-field">
            <label for="tts-local-model">Model</label>
            <DiscoveryCombobox
              id="tts-local-model"
              :model-value="localTtsModel"
              :options="modelChoices('tts-local')"
              :loaded="discovery['tts-local'].loaded"
              :loading="discovery['tts-local'].loading"
              label="Local TTS model"
              placeholder="Model ID"
              @update:model-value="updateTtsModel('local', $event)"
              @select="selectTtsModel('local', $event)"
            />
          </div>
          <div class="provider-field">
            <label for="tts-local-voice">Voice</label>
            <DiscoveryCombobox
              id="tts-local-voice"
              v-model="localTtsVoice"
              :options="voiceChoices('tts-local')"
              :loaded="false"
              label="Local TTS voice"
              placeholder="Voice ID"
            />
            <div class="voice-discovery-note">
              {{ voiceDiscoveryMessage('tts-local') }}
            </div>
          </div>
        </div>
        <div
          v-if="auth.isAdmin"
          class="row bordered compact-provider-row"
        >
          <div class="provider-field provider-key-field">
            <label for="tts-local-api-key">API key</label>
            <ProviderSecretInput
              id="tts-local-api-key"
              v-model="localTtsApiKey"
              class="provider-key"
              label="Local TTS API key"
              :placeholder="ttsProvider.config.local?.hasApiKey ? 'Encrypted key stored — blank keeps it' : 'Optional local API key'"
              @update:model-value="clearDiscovery('tts-local')"
            />
          </div>
          <button
            id="tts-local-discovery"
            class="pill action"
            type="button"
            :disabled="discovery['tts-local'].loading || !localTtsBaseUrl.trim()"
            @click="loadTtsModels('local')"
          >
            {{ discovery['tts-local'].loading ? 'Loading…' : discovery['tts-local'].loaded ? 'Refresh models' : 'Test & load models' }}
          </button>
          <button
            v-if="ttsProvider.config.local && !localTtsRemoved"
            class="pill action danger"
            type="button"
            @click="removeLocalTts"
          >
            Remove local
          </button>
        </div>
        <div
          v-if="auth.isAdmin"
          class="row bordered provider-heading"
        >
          <div class="row-text">
            <div class="row-title">
              Cloud TTS
            </div>
            <div class="row-sub">
              Enabled only through this explicit priority list; verse text is sent to the selected provider
            </div>
          </div>
          <div class="spacer" />
          <div class="priority-control">
            <label for="tts-cloud-priority">Priority</label>
            <select
              id="tts-cloud-priority"
              v-model.number="cloudTtsPriority"
              aria-label="Cloud TTS priority"
              name="tts-cloud-priority"
              class="setting-select priority-select"
              autocomplete="off"
              @change="cloudTtsRemoved = false"
            >
              <option :value="0">
                Disabled
              </option>
              <option :value="1">
                First
              </option>
              <option :value="2">
                Second
              </option>
              <option :value="3">
                Third
              </option>
            </select>
          </div>
        </div>
        <div
          v-if="auth.isAdmin"
          class="row bordered compact-provider-row"
        >
          <div class="provider-field">
            <label for="tts-cloud-provider">Provider</label>
            <select
              id="tts-cloud-provider"
              v-model="cloudTtsProvider"
              name="tts-cloud-provider"
              class="setting-select"
              autocomplete="off"
              @change="resetCloudTtsEndpoint"
            >
              <option value="venice">
                Venice
              </option>
              <option value="openai-compatible">
                OpenAI-compatible
              </option>
            </select>
          </div>
          <div class="provider-field provider-url-field">
            <label for="tts-cloud-base-url">Base URL</label>
            <input
              id="tts-cloud-base-url"
              v-model="cloudTtsBaseUrl"
              name="tts-cloud-base-url"
              class="provider-input provider-url"
              type="url"
              autocomplete="off"
              data-1p-ignore="true"
              data-bwignore="true"
              data-lpignore="true"
              @input="clearDiscovery('tts-cloud')"
            >
          </div>
        </div>
        <div
          v-if="auth.isAdmin"
          class="row bordered compact-provider-row"
        >
          <div class="provider-field">
            <label for="tts-cloud-model">Model</label>
            <DiscoveryCombobox
              id="tts-cloud-model"
              :model-value="cloudTtsModel"
              :options="modelChoices('tts-cloud')"
              :loaded="discovery['tts-cloud'].loaded"
              :loading="discovery['tts-cloud'].loading"
              label="Cloud TTS model"
              placeholder="Model ID"
              @update:model-value="updateTtsModel('cloud', $event)"
              @select="selectTtsModel('cloud', $event)"
              @commit="selectTtsModel('cloud', $event)"
            />
          </div>
          <div class="provider-field">
            <label for="tts-cloud-voice">Voice</label>
            <DiscoveryCombobox
              id="tts-cloud-voice"
              v-model="cloudTtsVoice"
              :options="voiceChoices('tts-cloud')"
              :loaded="cloudTtsProvider === 'venice' && discovery['tts-cloud'].voiceModel === cloudTtsModel"
              :loading="discovery['tts-cloud'].loading"
              label="Cloud TTS voice"
              placeholder="Voice ID"
            />
            <div
              v-if="voiceDiscoveryMessage('tts-cloud')"
              class="voice-discovery-note"
            >
              {{ voiceDiscoveryMessage('tts-cloud') }}
            </div>
          </div>
          <div class="provider-field provider-key-field">
            <label for="tts-cloud-api-key">API key</label>
            <ProviderSecretInput
              id="tts-cloud-api-key"
              v-model="cloudTtsApiKey"
              class="provider-key"
              label="Cloud TTS API key"
              :placeholder="ttsProvider.config.cloud?.hasApiKey ? 'Encrypted key stored' : 'API key'"
              @update:model-value="clearDiscovery('tts-cloud')"
            />
          </div>
          <button
            id="tts-cloud-discovery"
            class="pill action"
            type="button"
            :disabled="discovery['tts-cloud'].loading || !cloudTtsBaseUrl.trim()"
            @click="loadTtsModels('cloud')"
          >
            {{ discovery['tts-cloud'].loading ? 'Loading…' : discovery['tts-cloud'].loaded ? 'Refresh models' : 'Test & load models' }}
          </button>
          <button
            v-if="ttsProvider.config.cloud && !cloudTtsRemoved"
            class="pill action danger"
            type="button"
            @click="removeCloudTts"
          >
            Remove cloud
          </button>
        </div>
        <div
          v-if="!ttsOrderValid"
          class="row bordered provider-warning"
          role="alert"
        >
          Enabled providers need unique, consecutive priorities beginning with First.
        </div>
        <div
          v-if="ttsVoiceOptions"
          class="row bordered"
        >
          <div class="row-text">
            <label
              class="row-title"
              for="tts-preferred-voice"
            >Read-aloud voice</label>
            <div class="row-sub">
              Voice for the server’s local read-aloud provider
            </div>
          </div>
          <div class="spacer" />
          <select
            id="tts-preferred-voice"
            v-model="preferredTtsVoice"
            class="setting-select"
          >
            <option value="">
              Server default ({{ ttsVoiceOptions.default }})
            </option>
            <option
              v-for="voice in ttsVoiceOptions.approved"
              :key="voice"
              :value="voice"
            >
              {{ voice }}
            </option>
          </select>
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="tts-remote-audio-cache-size"
            >Remote audio buffer</label>
            <div class="row-sub">
              Verses buffered in the background and retained around the current verse (3–8)
            </div>
          </div>
          <div class="spacer" />
          <input
            id="tts-remote-audio-cache-size"
            v-model.number="remoteAudioCacheSize"
            name="tts-remote-audio-cache-size"
            class="setting-select priority-select"
            type="number"
            min="3"
            max="8"
            step="1"
          >
        </div>
        <div class="row bordered provider-actions">
          <span
            class="provider-message"
            role="status"
            :class="{ failed: ttsProvider.error || discovery['tts-local'].error || discovery['tts-cloud'].error || !ttsOrderValid }"
          >{{ ttsMessage }}</span>
          <div class="spacer" />
          <button
            class="pill action save-provider"
            :disabled="ttsProvider.loading || discovery['tts-local'].loading || discovery['tts-cloud'].loading || !ttsReadyToSave"
            @click="saveTtsConfig"
          >
            {{ ttsProvider.loading ? 'Saving…' : 'Save read-aloud' }}
          </button>
        </div>
        <div class="row bordered provider-actions">
          <div class="row-text">
            <div class="row-title">
              Test voice
            </div>
            <div
              class="row-sub"
              role="status"
              aria-live="polite"
            >
              {{ voiceTestError || (voiceTestPreparing ? 'Preparing voice sample…' : voiceTestComplete ? 'Voice sample complete' : 'Uses the saved read-aloud providers. Save changes before testing.') }}
            </div>
          </div>
          <div class="spacer" />
          <button
            v-if="voiceTestNeedsGesture"
            class="pill action"
            type="button"
            @click="recoverVoiceTest"
          >
            Tap to start audio
          </button>
          <button
            v-if="voiceTestActive && !voiceTestComplete && !voiceTestError"
            class="pill action"
            type="button"
            @click="stopVoiceTest"
          >
            Stop sample
          </button>
          <button
            v-else
            id="tts-test-voice"
            class="pill action"
            type="button"
            :disabled="!ttsProvider.ready || !voiceTestSupported || ttsProvider.loading"
            @click="testVoice"
          >
            Test voice
          </button>
        </div>
        <div class="row">
          <div class="row-text">
            <div class="row-title">
              Follow along
            </div>
            <div class="row-sub">
              Highlight each verse as it’s read aloud
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Follow along"
            :model-value="settings.followAlong"
            @update:model-value="settings.toggle('followAlong')"
          />
        </div>
      </div>

      <!-- Voice input -->
      <div
        v-if="auth.isAdmin"
        class="section-label"
      >
        Voice input
        <span class="soon">{{ sttOrder.length ? sttOrder.join(' → ') : 'disabled' }}</span>
      </div>
      <div
        v-if="auth.isAdmin"
        class="card"
      >
        <div
          v-if="deploymentProviders.stt"
          class="row bordered deployment-provider-row"
        >
          <div class="row-text">
            <div class="row-title">
              {{ providerTitle(deploymentProviders.stt) }}
              <span class="badge">Deployment default{{ sttProvider.config.deploymentDefault ? ' · active' : '' }}</span>
              <span
                class="badge"
                :class="`readiness-${deploymentProviders.stt.readiness.state}`"
              >
                {{ deploymentProviders.stt.readiness.state }}
              </span>
            </div>
            <div class="row-sub">
              {{ deploymentProviderDetail(deploymentProviders.stt) }}
            </div>
          </div>
          <div class="spacer" />
          <button
            class="pill action"
            type="button"
            @click="applyDeploymentProvider('stt')"
          >
            Use provider
          </button>
        </div>
        <div class="row bordered">
          <div class="row-text">
            <div class="row-title">
              Browser recognition
            </div>
            <div class="row-sub">
              Uses the browser’s recognition service when genuinely available; the browser vendor may process audio remotely
            </div>
          </div>
          <div class="spacer" />
          <div class="priority-control">
            <label for="stt-browser-priority">Priority</label>
            <select
              id="stt-browser-priority"
              v-model.number="browserSttPriority"
              name="stt-browser-priority"
              class="setting-select priority-select"
              autocomplete="off"
            >
              <option :value="0">
                Disabled
              </option>
              <option :value="1">
                First
              </option>
              <option :value="2">
                Second
              </option>
              <option :value="3">
                Third
              </option>
            </select>
          </div>
        </div>
        <div class="row bordered provider-heading">
          <div class="row-text">
            <div class="row-title">
              Local STT
            </div>
            <div class="row-sub">
              Records in this browser, then sends audio only to the configured local network or private sidecar
            </div>
          </div>
          <div class="spacer" />
          <div class="priority-control">
            <label for="stt-local-priority">Priority</label>
            <select
              id="stt-local-priority"
              v-model.number="localSttPriority"
              name="stt-local-priority"
              class="setting-select priority-select"
              autocomplete="off"
              @change="localSttRemoved = false"
            >
              <option :value="0">
                Disabled
              </option>
              <option :value="1">
                First
              </option>
              <option :value="2">
                Second
              </option>
              <option :value="3">
                Third
              </option>
            </select>
          </div>
        </div>
        <div class="row bordered compact-provider-row">
          <div class="provider-field provider-url-field">
            <label for="stt-local-base-url">Base URL</label>
            <input
              id="stt-local-base-url"
              v-model="localSttBaseUrl"
              name="stt-local-base-url"
              class="provider-input provider-url"
              type="url"
              autocomplete="off"
              data-1p-ignore="true"
              data-bwignore="true"
              data-lpignore="true"
              @input="clearDiscovery('stt-local')"
            >
          </div>
          <div class="provider-field">
            <label for="stt-local-model">Model</label>
            <DiscoveryCombobox
              id="stt-local-model"
              v-model="localSttModel"
              :options="modelChoices('stt-local')"
              :loaded="discovery['stt-local'].loaded"
              :loading="discovery['stt-local'].loading"
              label="Local STT model"
              placeholder="Model ID"
            />
          </div>
        </div>
        <div class="row bordered compact-provider-row">
          <div class="provider-field provider-key-field">
            <label for="stt-local-api-key">API key</label>
            <ProviderSecretInput
              id="stt-local-api-key"
              v-model="localSttApiKey"
              class="provider-key"
              label="Local STT API key"
              :placeholder="sttProvider.config.local?.hasApiKey ? 'Encrypted key stored — blank keeps it' : 'Optional local API key'"
              @update:model-value="clearDiscovery('stt-local')"
            />
          </div>
          <button
            class="pill action"
            type="button"
            :disabled="discovery['stt-local'].loading || !localSttBaseUrl.trim()"
            @click="loadSttModels('local')"
          >
            {{ discovery['stt-local'].loading ? 'Loading…' : discovery['stt-local'].loaded ? 'Refresh models' : 'Test & load models' }}
          </button>
          <button
            v-if="sttProvider.config.local && !localSttRemoved"
            class="pill action danger"
            type="button"
            @click="removeLocalStt"
          >
            Remove local
          </button>
        </div>
        <div class="row bordered provider-heading">
          <div class="row-text">
            <div class="row-title">
              Cloud STT
            </div>
            <div class="row-sub">
              Microphone audio leaves this deployment only when this tier is explicitly present in the saved order
            </div>
          </div>
          <div class="spacer" />
          <div class="priority-control">
            <label for="stt-cloud-priority">Priority</label>
            <select
              id="stt-cloud-priority"
              v-model.number="cloudSttPriority"
              name="stt-cloud-priority"
              class="setting-select priority-select"
              autocomplete="off"
              @change="cloudSttRemoved = false"
            >
              <option :value="0">
                Disabled
              </option>
              <option :value="1">
                First
              </option>
              <option :value="2">
                Second
              </option>
              <option :value="3">
                Third
              </option>
            </select>
          </div>
        </div>
        <div class="row bordered compact-provider-row">
          <div class="provider-field">
            <label for="stt-cloud-provider">Provider</label>
            <select
              id="stt-cloud-provider"
              v-model="cloudSttProvider"
              name="stt-cloud-provider"
              class="setting-select"
              autocomplete="off"
              @change="resetCloudSttEndpoint"
            >
              <option value="venice">
                Venice
              </option>
              <option value="openai-compatible">
                OpenAI-compatible
              </option>
            </select>
          </div>
          <div class="provider-field provider-url-field">
            <label for="stt-cloud-base-url">Base URL</label>
            <input
              id="stt-cloud-base-url"
              v-model="cloudSttBaseUrl"
              name="stt-cloud-base-url"
              class="provider-input provider-url"
              type="url"
              autocomplete="off"
              data-1p-ignore="true"
              data-bwignore="true"
              data-lpignore="true"
              @input="clearDiscovery('stt-cloud')"
            >
          </div>
        </div>
        <div class="row bordered compact-provider-row">
          <div class="provider-field">
            <label for="stt-cloud-model">Model</label>
            <DiscoveryCombobox
              id="stt-cloud-model"
              v-model="cloudSttModel"
              :options="modelChoices('stt-cloud')"
              :loaded="discovery['stt-cloud'].loaded"
              :loading="discovery['stt-cloud'].loading"
              label="Cloud STT model"
              placeholder="Model ID"
            />
          </div>
          <div class="provider-field provider-key-field">
            <label for="stt-cloud-api-key">API key</label>
            <ProviderSecretInput
              id="stt-cloud-api-key"
              v-model="cloudSttApiKey"
              class="provider-key"
              label="Cloud STT API key"
              :placeholder="sttProvider.config.cloud?.hasApiKey ? 'Encrypted key stored' : 'API key'"
              @update:model-value="clearDiscovery('stt-cloud')"
            />
          </div>
          <button
            class="pill action"
            type="button"
            :disabled="discovery['stt-cloud'].loading || !cloudSttBaseUrl.trim()"
            @click="loadSttModels('cloud')"
          >
            {{ discovery['stt-cloud'].loading ? 'Loading…' : discovery['stt-cloud'].loaded ? 'Refresh models' : 'Test & load models' }}
          </button>
          <button
            v-if="sttProvider.config.cloud && !cloudSttRemoved"
            class="pill action danger"
            type="button"
            @click="removeCloudStt"
          >
            Remove cloud
          </button>
        </div>
        <div
          v-if="!sttOrderValid"
          class="row bordered provider-warning"
          role="alert"
        >
          Enabled providers need unique, consecutive priorities beginning with First.
        </div>
        <div class="row provider-actions">
          <span
            class="provider-message"
            :class="{ failed: sttProvider.error || discovery['stt-local'].error || discovery['stt-cloud'].error || !sttOrderValid }"
          >{{ sttMessage }}</span>
          <div class="spacer" />
          <button
            class="pill action save-provider"
            :disabled="sttProvider.loading || discovery['stt-local'].loading || discovery['stt-cloud'].loading || !sttReadyToSave"
            @click="saveSttConfig"
          >
            {{ sttProvider.loading ? 'Saving…' : 'Save voice input' }}
          </button>
        </div>
      </div>

      <!-- Study partner -->
      <div
        id="study-partner-settings"
        ref="studyPartnerSection"
        class="section-label"
        tabindex="-1"
      >
        Study partner
        <span class="soon">{{ aiProvider.available ? 'connected' : 'not connected' }}</span>
      </div>
      <div class="card">
        <div class="row bordered">
          <div class="row-text">
            <div class="row-title long-title">
              Draw on the apocrypha
            </div>
            <div class="row-sub">
              Include non-canonical sources in answers, always labeled
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Draw on the apocrypha"
            :model-value="settings.drawApocrypha"
            @update:model-value="settings.toggle('drawApocrypha')"
          />
        </div>
        <div class="row">
          <div class="row-text">
            <div class="row-title">
              Always cite
            </div>
            <div class="row-sub">
              Repeat citations for each claim that uses the same verse
            </div>
          </div>
          <div class="spacer" />
          <Toggle
            label="Always cite"
            :model-value="settings.alwaysCite"
            @update:model-value="settings.toggle('alwaysCite')"
          />
        </div>
      </div>

      <template v-if="!auth.isAdmin">
        <div
          id="semantic-search"
          ref="semanticSection"
          class="section-label"
          tabindex="-1"
        >
          Semantic search
          <span
            class="soon"
            :class="{ failed: semanticIndex.statusLabelHasNotice }"
          >{{ semanticIndex.statusLabel }}</span>
        </div>
        <div class="card">
          <div class="row semantic-job">
            <div
              class="row-sub semantic-job-status"
              :class="{ failed: semanticIndex.statusHasNotice }"
            >
              <span>{{ semanticIndex.statusText }}</span>
              <span
                class="semantic-live sr-only"
                aria-live="polite"
              >{{ semanticIndex.announcedStatus }}</span>
            </div>
          </div>
        </div>
      </template>
    </div>
    <div
      v-if="auth.isAdmin"
      v-show="activeTab === 'administration'"
      id="administration-panel"
      class="wrap preferences-panel"
      role="tabpanel"
      aria-labelledby="administration-tab"
      tabindex="0"
    >
      <p class="provider-group-description">
        Affects everyone on this server
      </p>
      <h2
        id="study-partner-admin-settings"
        ref="studyPartnerAdminSection"
        class="section-label"
        tabindex="-1"
      >
        Study Partner provider
      </h2>
      <div class="card">
        <p class="soon shared-provider-tag">
          Applies to all users
        </p>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="study-provider-kind"
            >Provider</label>
            <div class="row-sub">
              Any OpenAI-compatible endpoint, Claude, or local Llama
            </div>
          </div>
          <div class="spacer" />
          <select
            id="study-provider-kind"
            v-model="providerKind"
            name="study-provider-kind"
            class="setting-select"
            autocomplete="off"
            @change="resetProviderEndpoint"
          >
            <option value="openai-compatible">
              OpenAI-compatible
            </option>
            <option value="anthropic">
              Anthropic
            </option>
            <option value="local">
              Local
            </option>
          </select>
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="study-provider-base-url"
            >Base URL</label>
            <div class="row-sub">
              Resolved by the Sword server, including inside containers
            </div>
          </div>
          <div class="spacer" />
          <input
            id="study-provider-base-url"
            v-model="providerBaseUrl"
            name="study-provider-base-url"
            class="provider-input provider-url"
            type="url"
            autocomplete="off"
            data-1p-ignore="true"
            data-bwignore="true"
            data-lpignore="true"
            @input="clearDiscovery('chat')"
          >
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="study-provider-model"
            >Model</label>
            <div class="row-sub">
              Exact model identifier expected by this provider
            </div>
          </div>
          <div class="spacer" />
          <div class="discovery-controls">
            <DiscoveryCombobox
              id="study-provider-model"
              v-model="providerModel"
              :options="modelChoices('chat')"
              :loaded="discovery.chat.loaded"
              :loading="discovery.chat.loading"
              label="Study partner model"
              placeholder="Model ID"
            />
            <button
              class="pill action"
              type="button"
              :disabled="discovery.chat.loading || !providerBaseUrl.trim()"
              @click="loadChatModels"
            >
              {{ discovery.chat.loading ? 'Loading…' : discovery.chat.loaded ? 'Refresh' : 'Test & load' }}
            </button>
          </div>
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="study-provider-api-key"
            >API key</label>
            <div
              id="study-provider-api-key-hint"
              class="row-sub"
            >
              {{ chatProviderKeyHint() }}
            </div>
          </div>
          <div class="spacer" />
          <ProviderSecretInput
            id="study-provider-api-key"
            v-model="providerApiKey"
            label="Study partner API key"
            description-id="study-provider-api-key-hint"
            :placeholder="aiProvider.provider?.hasApiKey ? '••••••••' : 'API key'"
            @update:model-value="clearDiscovery('chat')"
          />
        </div>
        <div class="row bordered provider-actions">
          <span
            class="provider-message"
            :class="{ failed: aiProvider.error || discovery.chat.error }"
            role="status"
          >{{ providerMessage }}</span>
          <div class="spacer" />
          <button
            v-if="aiProvider.provider"
            class="pill action danger"
            :disabled="aiProvider.loading"
            @click="removeProvider"
          >
            Disconnect
          </button>
          <button
            class="pill action save-provider"
            :disabled="aiProvider.loading || discovery.chat.loading || !providerModel.trim() || !providerBaseUrl.trim()"
            @click="saveProvider"
          >
            {{ aiProvider.loading ? 'Saving…' : 'Save provider' }}
          </button>
        </div>
      </div>

      <h2
        id="semantic-search"
        ref="semanticSection"
        class="section-label"
        tabindex="-1"
      >
        Shared semantic search
        <span
          class="soon"
          :class="{ failed: semanticIndex.statusLabelHasNotice }"
        >{{ semanticIndex.statusLabel }}</span>
      </h2>
      <div class="card">
        <div
          v-if="deploymentProviders.embeddings"
          class="row bordered deployment-provider-row"
        >
          <div class="row-text">
            <div class="row-title">
              {{ providerTitle(deploymentProviders.embeddings) }}
              <span class="badge">Deployment default{{ semanticIndex.provider?.deploymentDefault ? ' · active' : '' }}</span>
              <span
                class="badge"
                :class="`readiness-${deploymentProviders.embeddings.readiness.state}`"
              >
                {{ deploymentProviders.embeddings.readiness.state }}
              </span>
            </div>
            <div class="row-sub">
              {{ deploymentProviderDetail(deploymentProviders.embeddings) }}
            </div>
          </div>
          <div class="spacer" />
          <button
            class="pill action"
            type="button"
            @click="applyDeploymentProvider('embeddings')"
          >
            Use provider
          </button>
        </div>
        <div class="row bordered semantic-job">
          <div class="row-title">
            Vector index
          </div>
          <div
            class="semantic-job-actions"
          >
            <button
              class="pill action hover-line"
              type="button"
              :disabled="semanticIndex.building || semanticIndex.pending || !semanticIndex.provider"
              @click="rebuildSemanticIndex"
            >
              {{ semanticIndex.status.chunkCount ? 'Rebuild' : 'Build index' }}
            </button>
            <button
              v-if="semanticIndex.building"
              class="pill action"
              type="button"
              :disabled="semanticIndex.pending"
              @click="cancelSemanticIndex"
            >
              Cancel
            </button>
          </div>
          <div
            class="row-sub semantic-job-status"
            :class="{ failed: semanticIndex.statusHasNotice }"
          >
            <span>{{ semanticIndex.statusText }}</span>
            <span
              class="semantic-live sr-only"
              aria-live="polite"
            >{{ semanticIndex.announcedStatus }}</span>
          </div>
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="embedding-provider-kind"
            >Embedding provider</label>
            <div class="row-sub">
              OpenAI-compatible API or a local embeddings server
            </div>
          </div>
          <div class="spacer" />
          <select
            id="embedding-provider-kind"
            v-model="embeddingKind"
            name="embedding-provider-kind"
            class="setting-select"
            autocomplete="off"
            @change="resetEmbeddingEndpoint"
          >
            <option value="openai-compatible">
              OpenAI-compatible
            </option>
            <option value="local">
              Local
            </option>
          </select>
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="embedding-provider-base-url"
            >Embedding base URL</label>
            <div class="row-sub">
              The Sword server calls its /embeddings endpoint
            </div>
          </div>
          <div class="spacer" />
          <input
            id="embedding-provider-base-url"
            v-model="embeddingBaseUrl"
            name="embedding-provider-base-url"
            class="provider-input provider-url"
            type="url"
            autocomplete="off"
            data-1p-ignore="true"
            data-bwignore="true"
            data-lpignore="true"
            @input="markEmbeddingEdited(true)"
          >
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="embedding-provider-model"
            >Embedding model</label>
            <div class="row-sub">
              Use a model intended for semantic similarity
            </div>
          </div>
          <div class="spacer" />
          <div class="discovery-controls">
            <DiscoveryCombobox
              id="embedding-provider-model"
              v-model="embeddingModel"
              :options="modelChoices('embedding')"
              :loaded="discovery.embedding.loaded"
              :loading="discovery.embedding.loading"
              label="Embedding model"
              placeholder="Embedding model ID"
              @update:model-value="markEmbeddingEdited()"
            />
            <button
              v-if="auth.isAdmin"
              class="pill action"
              type="button"
              :disabled="discovery.embedding.loading || !embeddingBaseUrl.trim()"
              @click="loadEmbeddingModels"
            >
              {{ discovery.embedding.loading ? 'Loading…' : discovery.embedding.loaded ? 'Refresh' : 'Test & load' }}
            </button>
          </div>
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="embedding-provider-batch-size"
            >Rebuild batch size</label>
            <div class="row-sub">
              Maximum verses per provider request (1–64); oversized batches retry smaller
            </div>
          </div>
          <div class="spacer" />
          <input
            id="embedding-provider-batch-size"
            v-model.number="embeddingBatchSize"
            name="embedding-provider-batch-size"
            class="provider-input batch-size-input"
            type="number"
            min="1"
            max="64"
            step="1"
            inputmode="numeric"
            autocomplete="off"
            aria-label="Embedding rebuild batch size"
            @input="markEmbeddingEdited()"
          >
        </div>
        <div class="row bordered">
          <div class="row-text">
            <label
              class="row-title"
              for="embedding-provider-api-key"
            >Embedding API key</label>
            <div
              id="embedding-provider-api-key-hint"
              class="row-sub"
            >
              {{ providerKeyHint(semanticIndex.provider, embeddingKind, embeddingBaseUrl) }}
            </div>
          </div>
          <div class="spacer" />
          <ProviderSecretInput
            id="embedding-provider-api-key"
            v-model="embeddingApiKey"
            label="Embedding API key"
            description-id="embedding-provider-api-key-hint"
            :placeholder="semanticIndex.provider?.hasApiKey ? '••••••••' : 'API key'"
            @update:model-value="markEmbeddingEdited(true)"
          />
        </div>
        <div class="row provider-actions">
          <span
            class="provider-message"
            :class="{ failed: semanticIndex.error || discovery.embedding.error }"
          >{{ embeddingMessage }}</span>
          <div class="spacer" />
          <button
            v-if="semanticIndex.provider"
            class="pill action danger"
            :disabled="semanticIndex.loading || semanticIndex.building"
            @click="removeEmbeddingProvider"
          >
            Disconnect
          </button>
          <button
            class="pill action save-provider"
            :disabled="semanticIndex.loading || semanticIndex.building || discovery.embedding.loading || !embeddingModel.trim() || !embeddingBaseUrl.trim() || !embeddingBatchSizeValid"
            @click="saveEmbeddingProvider"
          >
            {{ semanticIndex.loading ? 'Saving…' : 'Save embedding provider' }}
          </button>
        </div>
      </div>
      <section aria-labelledby="storage-heading">
        <h2
          id="storage-heading"
          ref="storageHeading"
          class="section-label"
          tabindex="-1"
        >
          Storage
        </h2>
        <div class="card storage-card">
          <div class="row storage-row">
            <div class="row-text">
              <div class="row-title">
                Speech cache{{ storageUsage ? ` · ${storageSize(storageUsage.totalBytes)} total` : '' }}
              </div>
              <div
                v-if="storageUsage && !storageUsage.enabled"
                class="row-sub"
              >
                Playback caching is off.
              </div>
              <div
                class="row-sub danger"
                aria-live="polite"
              >
                {{ storageUsage?.lowSpace ? 'The speech cache limit exceeds the available disk space.' : '' }}
              </div>
              <div
                v-if="storageUsage && !hasStoredAudio"
                class="row-sub"
              >
                No cached audio.
              </div>
              <ul
                v-if="storageUsage?.voices.length"
                class="row-sub storage-voices"
                aria-label="Voices"
              >
                <li
                  v-for="voice in storageUsage.voices"
                  :key="voice.voice ?? ''"
                >
                  {{ voice.voice ?? 'Unknown voice' }} · {{ storageSize(voice.bytes) }}
                </li>
              </ul>
              <div
                v-if="storageUsage && storageUsage.translations.length > 1"
                class="row-sub"
              >
                Shared audio counts once in the total.
              </div>
              <div
                class="row-sub"
                role="status"
              >
                {{ storageActivity === 'loading' ? 'Loading storage…' : storageActivity === 'clearing' ? 'Clearing audio…' : storageStatus }}
              </div>
              <div
                class="row-sub provider-message failed"
                role="alert"
              >
                {{ storageError }}
              </div>
            </div>
            <button
              v-if="!storageUsage && !storageActivity && storageError"
              class="pill action"
              type="button"
              aria-label="Retry reading storage usage"
              @click="retryStorage"
            >
              Retry
            </button>
            <button
              v-else
              class="pill action danger"
              type="button"
              :disabled="!hasStoredAudio || !!storageActivity"
              @click="confirmStorageClear($event, {})"
            >
              Clear all
            </button>
          </div>
          <div
            v-for="translation in storageUsage?.translations"
            :key="translation.module"
            class="row storage-row"
          >
            <div class="row-text">
              <div class="row-title">
                {{ translation.module }} · {{ storageSize(translation.bytes) }}
              </div>
              <ul
                v-if="translation.voices.length"
                class="row-sub storage-voices"
                aria-label="Voices"
              >
                <li
                  v-for="voice in translation.voices"
                  :key="voice.voice ?? ''"
                >
                  {{ voice.voice ?? 'Unknown voice' }} · {{ storageSize(voice.bytes) }}
                </li>
              </ul>
            </div>
            <button
              class="pill action danger"
              type="button"
              :aria-label="`Clear ${translation.module} audio`"
              :disabled="!!storageActivity"
              @click="confirmStorageClear($event, { module: translation.module })"
            >
              Clear
            </button>
          </div>
        </div>
      </section>
      <ModalDialog
        v-if="storageConfirmation"
        labelledby="storage-clear-title"
        describedby="storage-clear-description"
        @close="storageConfirmation = undefined"
      >
        <div class="storage-dialog">
          <h2 id="storage-clear-title">
            {{ storageConfirmation.module ? `Clear audio for ${storageConfirmation.module}?` : 'Clear all audio cache?' }}
          </h2>
          <p
            id="storage-clear-description"
            class="row-sub"
          >
            <template v-if="storageConfirmation.module">
              Frees {{ storageConfirmation.size }}.
            </template>
            <template v-else>
              Frees {{ storageConfirmation.size }} across {{ storageConfirmation.translationCount }} translations for everyone on this server.
            </template>
            {{ storageConfirmation.bytes === 0 && storageConfirmation.module
              ? 'Audio shared with other translations stays in the cache.'
              : 'Audio will be generated again the next time anyone plays it.' }}
          </p>
          <div class="storage-dialog-actions">
            <button
              class="pill action"
              type="button"
              @click="storageConfirmation = undefined"
            >
              Cancel
            </button>
            <button
              class="pill action danger"
              type="button"
              :disabled="!canClearStorage(storageConfirmation)"
              @click="updateStorage(storageConfirmation)"
            >
              {{ storageConfirmation.module ? `Clear ${storageConfirmation.size}` : 'Clear all' }}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  </div>
</template>

<style scoped>
.scroll {
  flex: 1;
  overflow-y: auto;
}
.wrap {
  max-width: 640px;
  margin: 0 auto;
  padding: 64px 32px 100px;
}
h1 {
  font-weight: 500;
  font-size: 34px;
  margin: 0 0 36px;
}
.semantic-job {
  flex-wrap: wrap;
}
.semantic-job-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-width: 100%;
}
.semantic-job-actions button {
  min-width: 44px;
  min-height: 44px;
}
.semantic-job-actions button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
.semantic-job-status {
  flex-basis: 100%;
  min-width: 0;
}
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
#semantic-search { overflow-wrap: anywhere; }
#semantic-search .soon { font-size: 1rem; }
.font-choice-row .row-text { width: 100%; }
.font-choice-row .row-sub { margin-bottom: 12px; }
.provider-group-heading {
  margin: 36px 0 8px;
  font-size: 24px;
  font-weight: 500;
  color: var(--ink);
}
.provider-group-description {
  margin: 0 0 24px;
  color: var(--ink);
  font-size: 1rem;
}
.section-label {
  font-size: 11px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 10px;
}
.soon {
  letter-spacing: 0;
  text-transform: none;
  color: var(--muted);
  font-weight: 400;
  margin-left: 6px;
}
.card {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
  margin-bottom: 30px;
}
.row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 15px 18px;
}
.row.bordered {
  border-bottom: 1px solid var(--line);
}
.row-title {
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.row-title.long-title { font-size: 1rem; }
.row-sub {
  font-size: 1rem;
  color: var(--muted);
  margin-top: 2px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.row-text {
  min-width: 0;
}
.spacer {
  flex: 1;
  min-width: 0;
}
.segmented {
  display: flex;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
}
.theme-row,
.motion-row { flex-wrap: wrap; }
.theme-row .row-text,
.motion-row .row-text { flex: 1 1 160px; }
.theme-row .spacer,
.motion-row .spacer { display: none; }
.theme-row .segmented,
.motion-row .segmented {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
  overflow: visible;
}
.theme-row .seg,
.motion-row .seg {
  flex: 1 1 auto;
  min-width: 0;
  border-radius: 6px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.seg {
  border: none;
  cursor: pointer;
  padding: 8px 16px;
  font-size: 12.5px;
  font-weight: 600;
}
/* The chosen theme carries a check and heavier weight, not only the fill (#256). */
.seg[aria-pressed='true'] {
  font-weight: 800;
  box-shadow: inset 0 0 0 2px var(--ink);
}
.seg[aria-pressed='true']::before {
  content: '\2713\00a0';
}
.accent-row { flex-wrap: wrap; }
.eink-choice { min-width: 44px; min-height: 44px; }
.eink-accents,
.swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
  margin-inline-start: auto;
}
.eink-accents button,
.swatch {
  /* Give each name room for its longest word before wrapping buttons. */
  flex: 1 1 7rem;
  min-width: min-content;
  min-height: 44px;
  overflow-wrap: normal;
  word-break: normal;
  cursor: pointer;
}
.eink-accents button {
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 2px;
  padding: 4px 8px;
  border: 1px solid var(--ink);
  border-radius: 5px;
  background: var(--card);
  color: var(--ink);
  font: inherit;
  line-height: 1.4;
}
.eink-accents button[aria-pressed='true'] { border-width: 2px; }
.eink-accents button span { font-size: 0.8em; font-weight: 700; }
.swatch {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 8px;
  border: 2px solid transparent;
  border-radius: 8px;
  background: var(--card);
  color: var(--ink);
  font: 600 0.875rem/1.4 var(--font-ui);
}
.swatch[aria-pressed="true"] { border-color: var(--ink); }
.eink-accents button:focus-visible,
.swatch:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 4px;
}
.swatch-chip {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
}
.swatch-check {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  font-size: 14px;
  line-height: 1;
  /* Keep the contrasting outline entirely on the chip. */
  outline: 2px solid var(--card);
  border: 1px solid var(--ink);
  border-radius: 50%;
  background: var(--card);
  color: var(--ink);
}
@media (max-width: 560px) {
  .eink-accents button,
  .swatch { flex-basis: max(7rem, 50% - 4px); }
}
.stepper {
  display: flex;
  align-items: center;
  gap: 2px;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
}
.step {
  background: none;
  border: none;
  cursor: pointer;
  padding: 8px 13px;
  font-size: 15px;
  color: var(--ink);
}
.step-val {
  font-size: 12.5px;
  font-weight: 700;
  min-width: 48px;
  text-align: center;
}
.pill {
  background: none;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 13px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
}
.badge {
  margin-left: 7px;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--soft);
  border: 1px solid var(--line);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--muted);
  vertical-align: middle;
}
.setting-select {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 13px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
  cursor: pointer;
  width: min(260px, 42vw);
  min-width: 0;
  max-width: 260px;
  text-overflow: ellipsis;
}
#reader-reading-mode {
  min-height: 44px;
}
.provider-input {
  width: 220px;
  box-sizing: border-box;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 11px;
  color: var(--ink);
  font: inherit;
  font-size: 12.5px;
}
.provider-url { width: 270px; }
.batch-size-input { width: 88px; }
.provider-input:focus { outline: none; border-color: var(--accent); }
.priority-select { min-width: 92px; }
.priority-control {
  display: flex;
  align-items: center;
  gap: 8px;
}
.priority-control label,
.provider-field > label {
  color: var(--muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.provider-heading { background: color-mix(in srgb, var(--soft) 42%, transparent); }
.deployment-provider-row { background: color-mix(in srgb, var(--soft) 58%, transparent); }
.readiness-ready { color: #34744a; }
.readiness-starting,
.readiness-unavailable { color: var(--accent); }
.compact-provider-row { align-items: stretch; flex-wrap: wrap; }
.provider-field {
  display: flex;
  flex: 1 1 180px;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
}
.voice-discovery-note { color: var(--muted); font-size: 1rem; line-height: 1.5; }
.provider-url-field { flex-basis: 260px; }
.provider-key-field { flex-basis: 220px; }
.compact-provider-row .provider-input,
.compact-provider-row .provider-key,
.compact-provider-row .setting-select,
.compact-provider-row .discovery-combobox {
  width: 100%;
  max-width: none;
}
.compact-provider-row > .pill { align-self: flex-end; }
.discovery-controls { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
.provider-warning { color: var(--accent); font-size: 12px; }
.provider-actions { gap: 8px; }
.provider-message { font-size: 12px; color: var(--muted); }
.provider-message.failed, .semantic-job-status.failed, .soon.failed { color: var(--accent); }
.save-provider { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.danger { color: var(--accent); }
.pill.disabled {
  color: var(--muted);
  opacity: 0.7;
}
.pill.action {
  cursor: pointer;
}
.pill.action:disabled {
  opacity: 0.6;
  cursor: default;
}

.storage-row { flex-wrap: wrap; }
.storage-row .row-text { flex: 1 1 9rem; }
.storage-row + .storage-row { border-top: 1px solid var(--line); }
.storage-voices { margin: 2px 0 0; padding-inline-start: 1.2em; }
.storage-card .pill,
.storage-dialog .pill { min-width: 44px; min-height: 44px; }
.storage-card .pill:focus-visible,
.storage-dialog .pill:focus-visible,
#storage-heading:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.storage-dialog {
  box-sizing: border-box;
  width: min(100%, 28rem);
  min-width: 0;
  max-height: calc(100dvh - 40px);
  overflow: auto;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--card);
  color: var(--ink);
}
.storage-dialog h2 { margin: 0 0 8px; font-size: 1.25rem; font-weight: 600; overflow-wrap: anywhere; }
.storage-dialog-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 16px; }

@media (max-width: 560px) {
  .wrap {
    padding: 36px 16px 80px;
  }
  .row {
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .provider-input,
  .provider-url {
    width: 100%;
  }
  .provider-actions {
    width: 100%;
    flex-wrap: wrap;
  }
  .discovery-controls { width: 100%; flex-wrap: wrap; }
  .discovery-controls .discovery-combobox { flex: 1 1 100%; width: 100%; }
  .priority-control { width: 100%; justify-content: flex-end; }
  .provider-field { flex-basis: 100%; }
  .reading-select-row {
    align-items: stretch;
    flex-direction: column;
  }
  .reading-select-row .spacer {
    display: none;
  }
  .setting-select {
    width: 100%;
    max-width: none;
  }
}

.wrap.settings-heading { padding-bottom: 12px; }
.wrap.preferences-panel { padding-top: 0; }
.settings-heading [role="tablist"] { display: flex; flex-wrap: wrap; gap: 8px; }
.settings-tab { min-height: 44px; }
.shared-provider-tag { margin: 12px 16px 0; }
.settings-tab[aria-selected="true"] {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}
.settings-tab:focus-visible,
.preferences-panel:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.preferences-panel:focus-visible { outline-offset: -2px; }

.simple-description { font-size: 1rem; line-height: 1.5; margin: 8px 0 0; color: var(--muted); }
.simple-settings :deep(button), .simple-settings :deep(select), .simple-settings :deep(input) {
  min-height: 44px;
  min-width: 44px;
}
.simple-settings .swatches { flex-wrap: wrap; max-width: 100%; }
.simple-settings :deep(.toggle) { width: 50px; border-radius: 22px; }
.simple-settings :deep(.toggle .knob) { top: 12px; width: 20px; height: 20px; }
.simple-settings :deep(.toggle.on .knob) { left: 27px; }
</style>
