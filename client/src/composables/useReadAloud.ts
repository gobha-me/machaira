import { computed, onBeforeUnmount, ref, watch, type ComputedRef } from 'vue'
import { normalizeSpeechText, splitSpeechText, type VerseSpeechReference } from '@machaira/scripture'
import { api, ApiError, type TtsConfig, type TtsTier } from '../services/api'
import { useTtsProvider } from '../stores/ttsProvider'
import { speechWordAt } from '../utils/speechChunks'

export interface SpokenVerse {
  n: number
  text: string
  module?: string
  reference?: Omit<VerseSpeechReference, 'chunk'>
}

type QueuedVerse = Omit<SpokenVerse, 'reference'> & { reference?: VerseSpeechReference }

interface SpeechBoundaryEventLike {
  name?: string
  charIndex: number
  charLength?: number
}

interface SpeechSynthesisUtteranceLike {
  onstart: (() => void) | null
  onend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
  onboundary?: ((event: SpeechBoundaryEventLike) => void) | null
}

/**
 * The word being spoken, as reported by engine timings (SpeechSynthesis boundary
 * events). Offsets index the verse text with whitespace collapsed and trimmed.
 * Null when the engine provides no timings; follow-along then stays verse-level.
 */
export interface SpokenWord {
  verse: number
  start: number
  end: number
  text: string
}

interface SpeechSynthesisLike {
  readonly paused: boolean
  speak(utterance: SpeechSynthesisUtteranceLike): void
  cancel(): void
  pause(): void
  resume(): void
}

interface AudioLike {
  onended: (() => void) | null
  onerror: (() => void) | null
  readonly error?: { code: number } | null
  play(): Promise<void>
  pause(): void
}

class ReadAloudCancelledError extends Error {
  constructor() {
    super('Read-aloud was cancelled')
    this.name = 'ReadAloudCancelledError'
  }
}

export interface ReadAloudEnvironment {
  synthesis: SpeechSynthesisLike | null
  createUtterance: ((text: string, voiceURI?: string | null) => SpeechSynthesisUtteranceLike) | null
  createAudio: (() => {
    audio: AudioLike
    unlock: () => void
    setSource: (blob: Blob) => () => void
    dispose: () => void
  }) | null
  fetchAudio: (
    provider: 'local' | 'cloud', text: string, signal: AbortSignal, module?: string, verseRef?: VerseSpeechReference
  ) => Promise<Blob>
}

export interface ReadAloudOptions {
  verses: () => readonly SpokenVerse[]
  startVerse: () => number | null
  config: () => TtsConfig
  browserVoice?: () => string | null
  onComplete?: (chapterComplete: boolean) => void
}

type RemoteTier = 'local' | 'cloud'

interface RemoteEntry {
  key: string
  tier: RemoteTier
  index: number
  controller: AbortController
  promise: Promise<Blob>
  resolve: (blob: Blob) => void
  reject: (failure: Error) => void
  priority: 0 | 1
  started: boolean
  ready: boolean
}

const MAX_SYNTHESIS_CONCURRENCY = 2
// Allow the server's 60-second provider timeout plus ingress and body-download overhead.
const REMOTE_VERSE_TIMEOUT_MS = 90_000

class RemoteAudioBuffer {
  private readonly entries = new Map<string, RemoteEntry>()
  private readonly failedPrefetches = new Set<string>()
  private readonly queue: RemoteEntry[] = []
  private activeRequests = 0
  private cancelled = false

  constructor(
    private readonly verses: readonly QueuedVerse[],
    private readonly capacity: number,
    private readonly fetchAudio: ReadAloudEnvironment['fetchAudio'],
    private readonly onReady: (index: number) => void,
    private readonly concurrency = MAX_SYNTHESIS_CONCURRENCY
  ) {}

  private key(tier: RemoteTier, index: number): string {
    return `${tier}:${index}`
  }

  isReady(tier: RemoteTier, index: number): boolean {
    return this.entries.get(this.key(tier, index))?.ready === true
  }

  private request(tier: RemoteTier, index: number, foreground: boolean): Promise<Blob> {
    if (this.cancelled) return Promise.reject(new ReadAloudCancelledError())
    const key = this.key(tier, index)
    if (foreground) this.failedPrefetches.delete(key)
    const existing = this.entries.get(key)
    if (existing) {
      if (foreground && !existing.started && existing.priority !== 0) {
        existing.priority = 0
        this.queue.sort((left, right) => left.priority - right.priority)
      }
      return existing.promise
    }

    let resolve!: (blob: Blob) => void
    let reject!: (failure: Error) => void
    const promise = new Promise<Blob>((onResolve, onReject) => {
      resolve = onResolve
      reject = onReject
    })
    const entry: RemoteEntry = {
      key,
      tier,
      index,
      controller: new AbortController(),
      promise,
      resolve,
      reject,
      priority: foreground ? 0 : 1,
      started: false,
      ready: false
    }
    this.entries.set(key, entry)
    this.queue.push(entry)
    this.queue.sort((left, right) => left.priority - right.priority)
    if (!foreground) {
      // Background failures are observed here and retried only at the playhead.
      void promise.catch(() => {})
    }
    this.pump()
    return promise
  }

  private pump(): void {
    while (!this.cancelled
      && this.activeRequests < this.concurrency
      && this.queue.length) {
      const entry = this.queue.shift()!
      if (this.entries.get(entry.key) !== entry) continue
      entry.started = true
      this.activeRequests += 1
      void this.synthesize(entry)
    }
  }

  private async synthesize(entry: RemoteEntry): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: () => void = () => {}
    const interrupted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new ReadAloudCancelledError())
      entry.controller.signal.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        reject(new Error('Audio request timed out after 90 seconds'))
        entry.controller.abort()
      }, REMOTE_VERSE_TIMEOUT_MS)
    })
    try {
      // Race the whole download, not just headers. Abort alone cannot settle a
      // stalled adapter; the race also frees its concurrency slot on cancellation.
      const { text, module, reference } = this.verses[entry.index]!
      const signal = entry.controller.signal
      const downloading = reference
        ? this.fetchAudio(entry.tier, text, signal, reference.module, reference)
        : module === undefined
          ? this.fetchAudio(entry.tier, text, signal)
          : this.fetchAudio(entry.tier, text, signal, module)
      const blob = await Promise.race([interrupted, downloading])
      if (this.entries.get(entry.key) !== entry) return
      entry.ready = true
      this.onReady(entry.index)
      entry.resolve(blob)
    } catch (failure) {
      if (this.entries.get(entry.key) === entry) {
        this.entries.delete(entry.key)
        // Record failure before rejecting: a foreground continuation can maintain
        // the buffer before a promise catch callback would run.
        if (entry.priority === 1 && !(failure instanceof ReadAloudCancelledError)) {
          this.failedPrefetches.add(entry.key)
        }
      }
      entry.reject(failure instanceof Error ? failure : new Error('Remote synthesis failed'))
    } finally {
      clearTimeout(timer)
      entry.controller.signal.removeEventListener('abort', onAbort)
      this.activeRequests -= 1
      this.pump()
    }
  }

  private evict(entry: RemoteEntry): void {
    if (this.entries.get(entry.key) !== entry) return
    this.entries.delete(entry.key)
    this.failedPrefetches.delete(entry.key)
    if (entry.started) {
      entry.reject(new ReadAloudCancelledError())
      entry.controller.abort()
      return
    }
    const queued = this.queue.indexOf(entry)
    if (queued >= 0) this.queue.splice(queued, 1)
    entry.reject(new ReadAloudCancelledError())
  }

  clear(): void {
    for (const entry of [...this.entries.values()]) this.evict(entry)
    this.failedPrefetches.clear()
  }

  cancelAll(): void {
    this.cancelled = true
    this.clear()
  }

  current(tier: RemoteTier, index: number): Promise<Blob> {
    return this.request(tier, index, true)
  }

  maintain(tier: RemoteTier, playhead: number): void {
    const desired = new Set<number>([playhead])
    const previousKey = playhead > 0 ? this.key(tier, playhead - 1) : null
    if (previousKey && this.entries.has(previousKey)) desired.add(playhead - 1)

    for (let index = playhead + 1;
      index < this.verses.length && desired.size < this.capacity;
      index += 1) {
      desired.add(index)
    }
    for (let index = playhead - 2; index >= 0 && desired.size < this.capacity; index -= 1) {
      if (this.entries.has(this.key(tier, index))) desired.add(index)
    }

    for (const entry of [...this.entries.values()]) {
      if (entry.tier !== tier || !desired.has(entry.index)) this.evict(entry)
    }
    for (const failed of [...this.failedPrefetches]) {
      const separator = failed.indexOf(':')
      const failedTier = failed.slice(0, separator)
      const failedIndex = Number(failed.slice(separator + 1))
      if (failedTier !== tier || !desired.has(failedIndex)) this.failedPrefetches.delete(failed)
    }
    for (const index of desired) {
      const key = this.key(tier, index)
      if (!this.entries.has(key) && !this.failedPrefetches.has(key)) {
        void this.request(tier, index, false)
      }
    }
  }
}

export function availableBrowserVoices(): SpeechSynthesisVoice[] {
  return typeof window === 'undefined' ? [] : window.speechSynthesis?.getVoices?.() ?? []
}

function browserEnvironment(): ReadAloudEnvironment {
  const speechAvailable = typeof window !== 'undefined'
    && !!window.speechSynthesis
    && typeof SpeechSynthesisUtterance === 'function'
  const audioAvailable = typeof Audio !== 'undefined'
    && typeof URL !== 'undefined'
    && typeof URL.createObjectURL === 'function'
  return {
    synthesis: speechAvailable ? {
      get paused() { return window.speechSynthesis.paused },
      speak: (utterance) => window.speechSynthesis.speak(
        utterance as unknown as SpeechSynthesisUtterance
      ),
      cancel: () => window.speechSynthesis.cancel(),
      pause: () => window.speechSynthesis.pause(),
      resume: () => window.speechSynthesis.resume()
    } : null,
    createUtterance: speechAvailable
      ? (text, voiceURI) => {
          const utterance = new SpeechSynthesisUtterance(text)
          const voice = voiceURI && availableBrowserVoices().find((item) => item.voiceURI === voiceURI)
          if (voice) utterance.voice = voice
          return utterance as unknown as SpeechSynthesisUtteranceLike
        }
      : null,
    createAudio: audioAvailable ? () => {
      const audio = new Audio()
      let unlockUrl: string | null = null
      const releaseUnlock = () => {
        if (unlockUrl) URL.revokeObjectURL(unlockUrl)
        unlockUrl = null
      }
      return {
        audio: audio as unknown as AudioLike,
        unlock: () => {
          // Play a short silent PCM WAV during the click, before synthesis awaits.
          // Keep the element unmuted: muted autoplay need not grant audible playback.
          const samples = 800
          const wav = new Uint8Array(44 + samples)
          const view = new DataView(wav.buffer)
          const tag = (offset: number, text: string) => {
            for (let i = 0; i < text.length; i += 1) wav[offset + i] = text.charCodeAt(i)
          }
          tag(0, 'RIFF')
          view.setUint32(4, 36 + samples, true)
          tag(8, 'WAVEfmt ')
          view.setUint32(16, 16, true)
          view.setUint16(20, 1, true)
          view.setUint16(22, 1, true)
          view.setUint32(24, 8000, true)
          view.setUint32(28, 8000, true)
          view.setUint16(32, 1, true)
          view.setUint16(34, 8, true)
          tag(36, 'data')
          view.setUint32(40, samples, true)
          wav.fill(128, 44)
          // Match verse playback's blob: scheme, allowed by the server media CSP.
          const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
          audio.src = url
          releaseUnlock()
          unlockUrl = url
          // Unlock is best effort; actual verse playback offers gesture recovery.
          void audio.play().catch(() => {})
        },
        setSource: (blob) => {
          const url = URL.createObjectURL(blob)
          audio.src = url
          releaseUnlock()
          return () => URL.revokeObjectURL(url)
        },
        dispose: () => {
          audio.pause()
          audio.removeAttribute('src')
          audio.load()
          releaseUnlock()
        }
      }
    } : null,
    fetchAudio: (...args) => api.ttsSpeech(...args)
  }
}

function tierLabel(tier: TtsTier): string {
  if (tier === 'browser') return 'Browser voice'
  if (tier === 'local') return 'Local TTS'
  return 'Cloud TTS'
}

function copyConfig(config: TtsConfig): TtsConfig {
  return {
    ...config,
    order: [...config.order],
    local: config.local ? { ...config.local } : null,
    cloud: config.cloud ? { ...config.cloud } : null
  }
}

function remoteAvailable(config: TtsConfig, tier: RemoteTier): boolean {
  return config.enabledProviders?.includes(tier) ?? !!config[tier]
}

function failureDetail(tier: TtsTier, failure: unknown): string {
  if (failure instanceof ApiError) return `request failed (HTTP ${failure.status})`
  if (!(failure instanceof Error)) return 'an unexpected playback error occurred'
  if (failure.name === 'NotSupportedError') return 'the audio format is not supported by this browser'
  if (failure.name === 'AbortError') return 'the audio request or playback was interrupted'
  if (failure instanceof TypeError) return 'the network request failed; check the connection'
  const safeMessages = new Set([
    'Audio playback is unavailable in this browser',
    'Browser speech is unavailable',
    'Browser speech did not respond',
    'Browser speech stopped unexpectedly',
    'Audio request timed out after 90 seconds',
    'Generated audio could not be played',
    'Audio download failed',
    'Generated audio could not be decoded',
    'Audio format is not supported by this browser'
  ])
  if (safeMessages.has(failure.message)) return failure.message.toLowerCase()
  return tier === 'browser'
    ? 'browser speech failed unexpectedly'
    : 'remote playback failed unexpectedly'
}

export function createReadAloudController(
  options: ReadAloudOptions,
  environment: ReadAloudEnvironment = browserEnvironment()
) {
  const active = ref(false)
  const playing = ref(false)
  const paused = ref(false)
  const preparing = ref(false)
  const needsAudioGesture = ref(false)
  const preparedCount = ref(0)
  const preparationTarget = ref(0)
  const currentVerse = ref<number | null>(null)
  const currentIndex = ref<number | null>(null)
  const currentWord = ref<SpokenWord | null>(null)
  const currentProvider = ref<TtsTier | null>(null)
  const completed = ref(false)
  const chapterCompleted = ref(false)
  const error = ref<string | null>(null)
  const notice = ref<string | null>(null)
  let generation = 0
  let playbackGeneration = 0
  let config: TtsConfig | null = null
  let verses: readonly QueuedVerse[] = []
  // Offset of each queued chunk within its verse's whitespace-normalized text.
  let chunkOffsets: number[] = []
  // Count each verse once all its chunks are playable or already heard, including
  // audio consumed and evicted from the bounded buffer. Provider changes discard
  // preparation credit for unplayed audio, not actual playback progress.
  const preparedVerses = new Set<number>()
  const preparedChunks = new Set<number>()
  const pendingChunksByVerse = new Map<number, number>()
  const playedChunks = new Set<number>()
  let includesChapterStart = false
  let buffer: RemoteAudioBuffer | null = null
  let bufferedTier: RemoteTier | null = null
  let sessionAudio: ReturnType<NonNullable<ReadAloudEnvironment['createAudio']>> | null = null
  let currentAudio: AudioLike | null = null
  let retryAudio: (() => void) | null = null
  let pauseAudio: (() => void) | null = null
  let resumeBrowser: (() => void) | null = null
  let releasePause: (() => void) | null = null
  let cancelAudio: (() => void) | null = null
  let settleBrowser: ((failure?: Error) => void) | null = null
  let armBrowserWatchdog: (() => void) | null = null
  let browserWatchdog: ReturnType<typeof setTimeout> | null = null
  const unavailable = new Set<TtsTier>()

  const browserSupported = !!environment.synthesis && !!environment.createUtterance
  const remoteSupported = !!environment.createAudio
  const supported = computed(() => options.config().order.some((tier) => {
    if (tier === 'browser') return browserSupported
    return remoteSupported && remoteAvailable(options.config(), tier)
  }))
  function adjacentVerseIndex(offset: -1 | 1): number | null {
    const current = currentIndex.value
    if (current == null) return null
    let target = current + offset
    while (target >= 0 && target < verses.length && verses[target]!.n === verses[current]!.n) target += offset
    if (target < 0 || target >= verses.length) return null
    // Previous/next controls continue to address verses, even when a verse has
    // several chunks. A previous verse always restarts at its first chunk.
    while (target > 0 && verses[target - 1]!.n === verses[target]!.n) target -= 1
    return target
  }

  const canPrevious = computed(() => active.value
    && !preparing.value && !error.value && adjacentVerseIndex(-1) != null)
  const canNext = computed(() => active.value
    && !preparing.value && !error.value && adjacentVerseIndex(1) != null)

  const progress = computed(() => {
    if (completed.value) return 100
    const index = currentIndex.value
    return index == null || !verses.length ? 0 : Math.round(((index + 1) / verses.length) * 100)
  })

  const preparationProgress = computed(() => preparationTarget.value
    ? Math.round((preparedCount.value / preparationTarget.value) * 100)
    : 0)

  function markPrepared(index: number): void {
    if (preparedChunks.has(index)) return
    preparedChunks.add(index)
    const verse = verses[index]!.n
    const remaining = pendingChunksByVerse.get(verse)! - 1
    pendingChunksByVerse.set(verse, remaining)
    if (remaining === 0) preparedVerses.add(verse)
    preparedCount.value = preparedVerses.size
  }

  function resetPreparation(): void {
    preparedVerses.clear()
    preparedChunks.clear()
    pendingChunksByVerse.clear()
    preparedCount.value = 0
    for (const verse of verses) {
      pendingChunksByVerse.set(verse.n, (pendingChunksByVerse.get(verse.n) ?? 0) + 1)
    }
    preparationTarget.value = pendingChunksByVerse.size
    for (const index of playedChunks) markPrepared(index)
  }

  function clearBrowserTimer(): void {
    if (browserWatchdog) clearTimeout(browserWatchdog)
    browserWatchdog = null
  }

  function clearBrowserWatchdog(): void {
    clearBrowserTimer()
    armBrowserWatchdog = null
  }

  function cleanupAudio(): void {
    cancelAudio?.()
    cancelAudio = null
    retryAudio = null
    pauseAudio = null
    needsAudioGesture.value = false
    currentAudio = null
  }

  function cancelCurrentPlayback(): void {
    currentWord.value = null
    releasePause?.()
    releasePause = null
    paused.value = false
    const settle = settleBrowser
    settleBrowser = null
    clearBrowserWatchdog()
    settle?.(new ReadAloudCancelledError())
    try {
      environment.synthesis?.cancel()
      if (environment.synthesis?.paused) environment.synthesis.resume()
    } catch {
      // The browser speech queue is already empty.
    }
    cleanupAudio()
  }

  function cancelSession(): void {
    playbackGeneration += 1
    cancelCurrentPlayback()
    sessionAudio?.dispose()
    sessionAudio = null
    buffer?.cancelAll()
    buffer = null
    bufferedTier = null
    config = null
    preparing.value = false
    preparedCount.value = 0
    preparationTarget.value = 0
    preparedVerses.clear()
    preparedChunks.clear()
    pendingChunksByVerse.clear()
    playedChunks.clear()
  }

  function playBrowser(text: string, token: number, verse: number, offset: number): Promise<void> {
    const synthesis = environment.synthesis
    const createUtterance = environment.createUtterance
    if (!synthesis || !createUtterance) return Promise.reject(new Error('Browser speech is unavailable'))
    return new Promise((resolve, reject) => {
      const utterance = createUtterance(text, options.browserVoice?.())
      let settled = false
      let started = false
      const finish = (failure?: Error) => {
        if (settled) return
        settled = true
        utterance.onstart = null
        utterance.onboundary = null
        currentWord.value = null
        preparing.value = false
        playing.value = false
        clearBrowserWatchdog()
        settleBrowser = null
        resumeBrowser = null
        if (failure) reject(failure)
        else resolve()
      }
      const timeoutMs = Math.max(30_000, Math.min(120_000, text.length * 200))
      armBrowserWatchdog = () => {
        clearBrowserTimer()
        browserWatchdog = setTimeout(() => {
          finish(new Error('Browser speech did not respond'))
          try { synthesis.cancel() } catch { /* already stopped */ }
        }, timeoutMs)
      }
      settleBrowser = finish
      preparing.value = true
      resumeBrowser = () => {
        synthesis.resume()
        armBrowserWatchdog?.()
        preparing.value = !started
        playing.value = started
      }
      utterance.onstart = () => {
        if (settled) return
        started = true
        preparing.value = false
        if (paused.value) {
          synthesis.pause()
          return
        }
        playing.value = true
      }
      utterance.onboundary = (event) => {
        if (settled || token !== generation || paused.value) return
        if (event.name && event.name !== 'word') return
        let start = Math.floor(event.charIndex)
        if (!Number.isFinite(start) || start < 0 || start >= text.length) return
        while (start < text.length && /\s/.test(text[start]!)) start += 1
        const reported = event.charLength && Number.isFinite(event.charLength) && event.charLength > 0
          ? text.slice(start, start + event.charLength).trim()
          : ''
        const word = reported ? { index: start, segment: reported } : speechWordAt(text, start)
        if (!word) {
          currentWord.value = null
          return
        }
        currentWord.value = {
          verse,
          start: offset + word.index,
          end: offset + word.index + word.segment.length,
          text: word.segment
        }
      }
      utterance.onend = () => finish()
      utterance.onerror = () => {
        // Stop/seek settle the owned utterance before cancelling the browser queue.
        // A cancellation event on an unsettled current utterance is a playback failure.
        if (token !== generation) {
          finish(new ReadAloudCancelledError())
          return
        }
        finish(new Error('Browser speech stopped unexpectedly'))
      }
      if (paused.value) synthesis.pause()
      synthesis.speak(utterance)
      if (!paused.value) armBrowserWatchdog()
    })
  }

  async function playRemote(blob: Blob, token: number): Promise<void> {
    if (!sessionAudio) throw new Error('Audio playback is unavailable in this browser')
    if (token !== generation) throw new ReadAloudCancelledError()
    cleanupAudio()
    const created = sessionAudio
    const releaseSource = created.setSource(blob)
    currentAudio = created.audio
    await new Promise<void>((resolve, reject) => {
      let settled = false
      let released = false
      let pendingPlays = 0
      let attempt = 0
      let releaseAfterPlaySettles = false

      const release = () => {
        if (released) return
        released = true
        releaseSource()
      }
      const clearOwnership = () => {
        created.audio.onended = null
        created.audio.onerror = null
        if (currentAudio !== created.audio) return
        currentAudio = null
        cancelAudio = null
        retryAudio = null
        pauseAudio = null
        needsAudioGesture.value = false
      }
      const finish = (failure?: Error, releaseNow = true) => {
        if (settled) return
        settled = true
        preparing.value = false
        playing.value = false
        clearOwnership()
        if (releaseNow) release()
        if (failure) reject(failure)
        else resolve()
      }

      cancelAudio = () => {
        if (settled) return
        const releaseAfterPause = pendingPlays === 0
        if (!releaseAfterPause) releaseAfterPlaySettles = true
        finish(new ReadAloudCancelledError(), false)
        created.audio.pause()
        if (releaseAfterPause) release()
      }
      created.audio.onended = () => finish()
      created.audio.onerror = () => {
        const messages: Record<number, string> = {
          2: 'Audio download failed',
          3: 'Generated audio could not be decoded',
          4: 'Audio format is not supported by this browser'
        }
        finish(new Error(messages[created.audio.error?.code ?? 0] ?? 'Generated audio could not be played'))
      }

      const playbackFailed = (failure: unknown) => {
        if (settled) return
        preparing.value = false
        if (failure && typeof failure === 'object' && 'name' in failure && failure.name === 'NotAllowedError') {
          // Keep the ready source and provider: retry play() directly in the next click.
          needsAudioGesture.value = true
          playing.value = false
          return
        }
        finish(failure instanceof Error ? failure : new Error('Generated audio could not be played'))
      }
      const attemptPlay = () => {
        const thisAttempt = ++attempt
        playing.value = false
        preparing.value = true
        let playPromise: Promise<void>
        try {
          playPromise = created.audio.play()
        } catch (failure) {
          playbackFailed(failure)
          return
        }
        pendingPlays += 1
        const playFinished = () => {
          pendingPlays -= 1
          if (releaseAfterPlaySettles && pendingPlays === 0) release()
          return !settled && thisAttempt === attempt && !paused.value
        }
        void playPromise.then(
          () => {
            if (!playFinished()) return
            preparing.value = false
            playing.value = true
            needsAudioGesture.value = false
          },
          (failure) => {
            if (playFinished()) playbackFailed(failure)
          }
        )
      }
      retryAudio = attemptPlay
      pauseAudio = () => {
        // pause() can reject an unresolved play() promise. Its outcome must
        // not trigger fallback or change the state of a later resume attempt.
        attempt += 1
        created.audio.pause()
        preparing.value = false
      }
      if (!paused.value) attemptPlay()
    })
  }

  function isCurrentRun(token: number, playToken: number): boolean {
    return token === generation && playToken === playbackGeneration
  }

  async function currentRemoteBlob(
    tier: RemoteTier,
    index: number,
    token: number,
    playToken: number
  ): Promise<Blob> {
    if (!buffer) throw new ReadAloudCancelledError()
    if (buffer.isReady(tier, index)) return buffer.current(tier, index)
    preparing.value = true
    try {
      return await buffer.current(tier, index)
    } finally {
      if (isCurrentRun(token, playToken)) preparing.value = false
    }
  }

  async function playVerse(
    verse: SpokenVerse,
    index: number,
    token: number,
    playToken: number
  ): Promise<void> {
    const selected = config!
    const order = selected.order.filter((tier) => !unavailable.has(tier))
    let lastFailure = 'No read-aloud provider is available'
    for (const tier of order) {
      if (tier === 'browser' && !browserSupported) continue
      if (tier !== 'browser' && (!remoteSupported || !remoteAvailable(selected, tier))) continue
      try {
        currentProvider.value = tier
        currentVerse.value = verse.n
        currentIndex.value = index
        currentWord.value = null
        if (tier === 'browser') {
          await playBrowser(verse.text, token, verse.n, chunkOffsets[index] ?? 0)
        } else {
          if (bufferedTier !== tier) {
            buffer?.clear()
            resetPreparation()
            bufferedTier = tier
          }
          // Queue the playhead first; later syntheses must never gate its playback.
          const pending = currentRemoteBlob(tier, index, token, playToken)
          buffer?.maintain(tier, index)
          const blob = await pending
          if (!isCurrentRun(token, playToken)) throw new ReadAloudCancelledError()
          buffer?.maintain(tier, index)
          await playRemote(blob, token)
        }
        return
      } catch (failure) {
        if (!isCurrentRun(token, playToken) || failure instanceof ReadAloudCancelledError) throw failure
        lastFailure = `${tierLabel(tier)} failed at verse ${verse.n}: ${failureDetail(tier, failure)}. Check Listening settings and provider availability.`
        unavailable.add(tier)
        if (tier !== 'browser') {
          buffer?.clear()
          bufferedTier = null
          resetPreparation()
        }
        const next = order.find((candidate) => {
          if (unavailable.has(candidate)) return false
          if (candidate === 'browser') return browserSupported
          return remoteSupported && remoteAvailable(selected, candidate)
        })
        notice.value = next
          ? `${tierLabel(tier)} failed at verse ${verse.n}; continuing with ${tierLabel(next)}`
          : null
      }
    }
    throw new Error(lastFailure)
  }

  async function run(token: number, playToken: number, startIndex: number): Promise<void> {
    try {
      for (let index = startIndex; index < verses.length; index += 1) {
        if (!isCurrentRun(token, playToken)) return
        await playVerse(verses[index]!, index, token, playToken)
        if (!isCurrentRun(token, playToken)) return
        playedChunks.add(index)
        // An end event can race a pause click. Never advance while paused.
        while (paused.value && isCurrentRun(token, playToken)) {
          await new Promise<void>(resolve => { releasePause = resolve })
        }
      }
      if (!isCurrentRun(token, playToken)) return
      playing.value = false
      chapterCompleted.value = includesChapterStart && playedChunks.size === verses.length
      completed.value = true
      currentProvider.value = null
      options.onComplete?.(chapterCompleted.value)
    } catch (failure) {
      if (!isCurrentRun(token, playToken) || failure instanceof ReadAloudCancelledError) return
      playing.value = false
      paused.value = false
      error.value = (failure as Error).message
      currentProvider.value = null
    }
  }

  function beginRun(startIndex: number): void {
    const token = generation
    const playToken = ++playbackGeneration
    cancelCurrentPlayback()
    playing.value = false
    preparing.value = false
    completed.value = false
    chapterCompleted.value = false
    error.value = null
    notice.value = null
    void run(token, playToken, startIndex)
  }

  function start(): void {
    if (!supported.value) return
    const chapterVerses = options.verses()
    const found = chapterVerses.findIndex((verse) => verse.n === options.startVerse())
    let chunked = false
    const offsets: number[] = []
    // Snapshot the chapter tail and retain verse numbers across bounded chunks.
    const queued = chapterVerses.slice(Math.max(0, found)).flatMap((verse) => {
      const parts = splitSpeechText(verse.text)
      chunked ||= parts.length > 1
      const normalized = normalizeSpeechText(verse.text)
      let cursor = 0
      for (const part of parts) {
        const at = normalized.indexOf(part, cursor)
        const offset = at >= 0 ? at : cursor
        offsets.push(offset)
        cursor = offset + part.length
      }
      return parts.map((text, chunk) => ({
        ...verse, text, reference: verse.reference && { ...verse.reference, chunk }
      }))
    })
    if (!queued.length) {
      stop()
      return
    }
    generation += 1
    cancelSession()
    unavailable.clear()
    verses = queued
    // Empty verses produce no speech. A selected tail cannot earn credit for
    // earlier speakable text that was never part of its queue.
    includesChapterStart = !chapterVerses.slice(0, Math.max(0, found)).some(verse => verse.text.trim())
    chunkOffsets = offsets
    resetPreparation()
    config = copyConfig(options.config())
    if (config.order.some((tier) => tier !== 'browser' && remoteAvailable(config!, tier)) && environment.createAudio) {
      // start() is called synchronously by Listen (also when browser speech is first).
      try {
        sessionAudio = environment.createAudio()
        sessionAudio.unlock()
      } catch {
        // An unlock failure must not prevent synthesis or explicit tap recovery.
      }
    }
    buffer = new RemoteAudioBuffer(verses, config.remoteAudioCacheSize, environment.fetchAudio, markPrepared,
      chunked ? 1 : MAX_SYNTHESIS_CONCURRENCY)
    active.value = true
    playing.value = false
    completed.value = false
    chapterCompleted.value = false
    error.value = null
    notice.value = null
    currentVerse.value = null
    currentIndex.value = null
    currentProvider.value = null
    beginRun(0)
  }

  function toggle(): void {
    if (active.value) stop()
    else start()
  }

  function recoverAudio(): void {
    if (!needsAudioGesture.value) return
    needsAudioGesture.value = false
    retryAudio?.()
  }

  function togglePlayback(): void {
    if (needsAudioGesture.value) {
      recoverAudio()
      return
    }
    if (error.value) {
      retry()
      return
    }
    if (completed.value) {
      start()
      return
    }
    if (!active.value) {
      start()
      return
    }
    if (!paused.value) {
      paused.value = true
      playing.value = false
      if (currentProvider.value === 'browser' && settleBrowser) {
        clearBrowserTimer()
        environment.synthesis?.pause()
      } else {
        pauseAudio?.()
      }
      return
    }
    paused.value = false
    // A browser utterance can finish while paused; resume its global queue
    // even if that utterance has already released its resume callback.
    if (currentProvider.value === 'browser' && !resumeBrowser && environment.synthesis?.paused) {
      environment.synthesis.resume()
    }
    if (releasePause) {
      const release = releasePause
      releasePause = null
      release()
    } else if (currentProvider.value === 'browser') {
      resumeBrowser?.()
    } else {
      retryAudio?.()
    }
  }

  function retry(): void {
    if (!active.value || !error.value || currentIndex.value == null) return
    unavailable.clear()
    // Retry is a user gesture; keep the failed playhead and the chapter queue.
    try { sessionAudio?.unlock() } catch { /* explicit tap recovery is still available */ }
    beginRun(currentIndex.value)
  }

  function seek(offset: -1 | 1): void {
    if (!active.value || preparing.value || currentIndex.value == null) return
    const target = adjacentVerseIndex(offset)
    if (target != null) beginRun(target)
  }

  function previous(): void {
    seek(-1)
  }

  function next(): void {
    seek(1)
  }

  function stop(): void {
    generation += 1
    cancelSession()
    unavailable.clear()
    active.value = false
    playing.value = false
    currentVerse.value = null
    currentIndex.value = null
    currentWord.value = null
    currentProvider.value = null
    completed.value = false
    chapterCompleted.value = false
    error.value = null
    notice.value = null
  }

  return {
    supported: supported as ComputedRef<boolean>,
    active,
    playing,
    paused,
    preparing,
    needsAudioGesture,
    preparedCount,
    preparationTarget,
    preparationProgress,
    currentVerse,
    currentWord,
    currentProvider,
    completed,
    chapterCompleted,
    error,
    notice,
    progress,
    canPrevious,
    canNext,
    start,
    toggle,
    togglePlayback,
    recoverAudio,
    retry,
    previous,
    next,
    stop
  }
}

export function readAloudConfig(config: TtsConfig, voiceURI?: string | null): TtsConfig {
  if (config.personalOrder || !config.order.length || !voiceURI
    || !availableBrowserVoices().some((voice) => voice.voiceURI === voiceURI)) return config
  return { ...config, order: ['browser', ...config.order.filter((tier) => tier !== 'browser')] }
}

export function useReadAloud(options: Omit<ReadAloudOptions, 'config'>) {
  const tts = useTtsProvider()
  const controller = createReadAloudController({
    ...options,
    config: () => readAloudConfig(tts.config, options.browserVoice?.())
  })
  watch(() => tts.config, controller.stop, { deep: true })
  onBeforeUnmount(controller.stop)
  return controller
}
