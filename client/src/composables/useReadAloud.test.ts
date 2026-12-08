import { describe, expect, it, vi } from 'vitest'
import {
  createReadAloudController,
  type ReadAloudEnvironment
} from './useReadAloud'
import { api, ApiError, type TtsConfig } from '../services/api'

class FakeUtterance {
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null

  constructor(readonly text: string) {}
}

class FakeAudio {
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  error: { code: number } | null = null
  play = vi.fn<() => Promise<void>>(async () => undefined)
  pause = vi.fn()
}

function config(order: TtsConfig['order'] = ['browser']): TtsConfig {
  return {
    order,
    remoteAudioCacheSize: 4,
    local: {
      provider: 'openai-compatible', baseUrl: 'http://tts.local/v1',
      model: 'kokoro', voice: 'af_heart', hasApiKey: false
    },
    cloud: {
      provider: 'venice', baseUrl: 'https://api.venice.ai/api/v1',
      model: 'tts-kokoro', voice: 'af_sky', hasApiKey: true
    }
  }
}

function environment() {
  const utterances: FakeUtterance[] = []
  const audios: FakeAudio[] = []
  const releases: ReturnType<typeof vi.fn>[] = []
  const unlock = vi.fn()
  const dispose = vi.fn()
  const synthesis = {
    paused: false,
    speak: vi.fn((utterance: FakeUtterance) => utterances.push(utterance)),
    cancel: vi.fn(),
    pause: vi.fn(() => { synthesis.paused = true }),
    resume: vi.fn(() => { synthesis.paused = false })
  }
  const fetchAudio = vi.fn(async (
    _provider: 'local' | 'cloud',
    _text: string,
    _signal: AbortSignal
  ) => new Blob(['audio'], { type: 'audio/mpeg' }))
  const result: ReadAloudEnvironment = {
    synthesis,
    createUtterance: (text) => new FakeUtterance(text),
    createAudio: () => {
      const audio = new FakeAudio()
      audios.push(audio)
      return {
        audio, unlock, dispose,
        setSource: () => {
          const release = vi.fn()
          releases.push(release)
          return release
        }
      }
    },
    fetchAudio
  }
  return { result, utterances, audios, releases, synthesis, fetchAudio, unlock, dispose }
}

describe('read-aloud controller', () => {
  it('reports an honest unsupported state and never invokes unlisted remote providers', () => {
    const fetchAudio = vi.fn(async () => new Blob(['audio']))
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'In the beginning' }],
      startVerse: () => null,
      config: () => config(['browser'])
    }, {
      synthesis: null,
      createUtterance: null,
      createAudio: null,
      fetchAudio
    })

    expect(controller.supported.value).toBe(false)
    controller.start()
    expect(controller.active.value).toBe(false)
    expect(fetchAudio).not.toHaveBeenCalled()
  })

  it('starts browser speech at the selected verse and completes naturally', async () => {
    const complete = vi.fn()
    const { result, utterances } = environment()
    const controller = createReadAloudController({
      verses: () => [
        { n: 1, text: 'one' },
        { n: 2, text: 'two' },
        { n: 3, text: 'three' }
      ],
      startVerse: () => 2,
      config: () => config(['browser']),
      onComplete: complete
    }, result)

    controller.start()
    expect(controller.currentVerse.value).toBe(2)
    expect(controller.currentProvider.value).toBe('browser')
    expect(utterances.map((utterance) => utterance.text)).toEqual(['two'])
    utterances[0].onend?.()
    await vi.waitFor(() => expect(utterances).toHaveLength(2))
    expect(controller.currentVerse.value).toBe(3)
    utterances[1].onend?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
    expect(controller.progress.value).toBe(100)
    expect(complete).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledWith(false)
    expect(controller.chapterCompleted.value).toBe(false)
  })

  it('does not count an unfinished chunk when seeking past the rest of a long verse', async () => {
    const complete = vi.fn()
    const { result, utterances } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'a'.repeat(600) }, { n: 2, text: 'two' }],
      startVerse: () => null,
      config: () => config(['browser']),
      onComplete: complete
    }, result)
    try {
      controller.start()
      utterances[0]!.onend?.()
      await vi.waitFor(() => expect(utterances).toHaveLength(2))
      utterances[1]!.onstart?.()
      controller.next()
      expect(utterances[2]!.text).toBe('two')
      utterances[2]!.onend?.()
      await vi.waitFor(() => expect(controller.completed.value).toBe(true))
      expect(complete).toHaveBeenLastCalledWith(false)
      expect(controller.chapterCompleted.value).toBe(false)

      controller.start()
      expect(controller.chapterCompleted.value).toBe(false)
      for (const i of [3, 4, 5]) {
        await vi.waitFor(() => expect(utterances).toHaveLength(i + 1))
        utterances[i]!.onend?.()
      }
      await vi.waitFor(() => expect(controller.completed.value).toBe(true))
      expect(complete).toHaveBeenLastCalledWith(true)
      expect(controller.chapterCompleted.value).toBe(true)
      controller.stop()
      expect(controller.chapterCompleted.value).toBe(false)
    } finally {
      controller.stop()
    }
  })

  it('reuses one audio element and releases each verse source', async () => {
    const { result, fetchAudio, audios, releases } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)

    controller.start()
    expect(controller.preparationTarget.value).toBe(2)
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(1))
    expect(fetchAudio).toHaveBeenCalledTimes(2)
    expect(fetchAudio.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['local', 'one'], ['local', 'two']
    ])
    expect(controller.preparedCount.value).toBe(2)
    audios[0].onended?.()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(2))
    expect(releases[0]).toHaveBeenCalledOnce()
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
    expect(releases[1]).toHaveBeenCalledOnce()
    expect(audios).toHaveLength(1)
  })

  it('queues a pause during remote preparation and holds ready audio until resume', async () => {
    let resolveFetch!: (blob: Blob) => void
    const { result, audios } = environment()
    result.fetchAudio = vi.fn(() => new Promise<Blob>((resolve) => {
      resolveFetch = resolve
    }))
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)

    controller.start()
    expect(controller.preparing.value).toBe(true)
    expect(controller.playing.value).toBe(false)
    controller.togglePlayback()
    expect(controller.playing.value).toBe(false)

    expect(controller.paused.value).toBe(true)
    resolveFetch(new Blob(['audio'], { type: 'audio/mpeg' }))
    await vi.waitFor(() => expect(controller.preparationProgress.value).toBe(100))
    await vi.waitFor(() => expect(controller.preparing.value).toBe(false))
    expect(audios[0].play).not.toHaveBeenCalled()
    expect(controller.currentVerse.value).toBe(1)
    expect(controller.completed.value).toBe(false)
    controller.togglePlayback()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(1))
    expect(controller.playing.value).toBe(true)
    expect(controller.paused.value).toBe(false)
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
  })

  it('holds the next verse when paused during inter-verse synthesis', async () => {
    const { result, audios, fetchAudio } = environment()
    let resolveNext!: (blob: Blob) => void
    fetchAudio.mockImplementation((_tier, text) => text === 'two'
      ? new Promise<Blob>(resolve => { resolveNext = resolve })
      : Promise.resolve(new Blob(['audio'])))
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => null, config: () => config(['local'])
    }, result)
    try {
      controller.start()
      await vi.waitFor(() => expect(controller.playing.value).toBe(true))
      audios[0].onended?.()
      await vi.waitFor(() => expect(controller.preparing.value).toBe(true))
      controller.togglePlayback()
      resolveNext(new Blob(['audio']))
      await vi.waitFor(() => expect(controller.preparing.value).toBe(false))
      expect(audios[0].play).toHaveBeenCalledOnce()
      expect(controller.currentVerse.value).toBe(2)
      expect(controller.paused.value).toBe(true)
      controller.togglePlayback()
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(2))
      expect(controller.currentVerse.value).toBe(2)
      audios[0].onended?.()
      await vi.waitFor(() => expect(controller.completed.value).toBe(true))
    } finally { controller.stop() }
  })

  it.each(['resolve', 'reject'] as const)('ignores a stale pending play %s after pause and resume', async (outcome) => {
    const { result, audios, fetchAudio } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null, config: () => config(['local', 'cloud'])
    }, result)
    try {
      controller.start()
      let resolvePlay!: () => void
      let rejectPlay!: (error: Error) => void
      audios[0].play.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
        resolvePlay = resolve
        rejectPlay = reject
      }))
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
      controller.togglePlayback()
      expect(audios[0].pause).toHaveBeenCalledOnce()
      expect(controller.paused.value).toBe(true)
      expect(controller.playing.value).toBe(false)
      controller.togglePlayback()
      await vi.waitFor(() => expect(controller.playing.value).toBe(true))
      if (outcome === 'resolve') resolvePlay()
      else rejectPlay(new DOMException('Playback interrupted', 'AbortError'))
      await Promise.resolve()
      await Promise.resolve()
      expect(controller.playing.value).toBe(true)
      expect(controller.currentProvider.value).toBe('local')
      expect(fetchAudio).toHaveBeenCalledOnce()
      expect(controller.error.value).toBeNull()
      expect(audios[0].play).toHaveBeenCalledTimes(2)
    } finally { controller.stop() }
  })

  it('pauses browser speech before start and preserves the same utterance on resume', async () => {
    const { result, utterances, synthesis } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => null, config: () => config(['browser'])
    }, result)
    try {
      controller.start()
      controller.togglePlayback()
      expect(synthesis.paused).toBe(true)
      expect(controller.paused.value).toBe(true)
      utterances[0].onstart?.()
      expect(controller.playing.value).toBe(false)
      expect(controller.currentVerse.value).toBe(1)
      expect(utterances).toHaveLength(1)
      controller.togglePlayback()
      expect(synthesis.paused).toBe(false)
      expect(controller.playing.value).toBe(true)
      controller.togglePlayback()
      expect(synthesis.paused).toBe(true)
      expect(controller.playing.value).toBe(false)
      controller.togglePlayback()
      expect(synthesis.paused).toBe(false)
      expect(controller.playing.value).toBe(true)
      utterances[0].onend?.()
      await vi.waitFor(() => expect(utterances).toHaveLength(2))
      expect(controller.currentVerse.value).toBe(2)
    } finally { controller.stop() }
  })

  it('does not advance when an end event races a pause, and cancels that wait on close', async () => {
    const { result, audios } = environment()
    const complete = vi.fn()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => null, config: () => config(['local']), onComplete: complete
    }, result)
    try {
      controller.start()
      await vi.waitFor(() => expect(controller.playing.value).toBe(true))
      controller.togglePlayback()
      audios[0].onended?.()
      await Promise.resolve()
      await Promise.resolve()
      expect(controller.currentVerse.value).toBe(1)
      expect(audios[0].play).toHaveBeenCalledOnce()
      controller.togglePlayback()
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(2))
      controller.togglePlayback()
      audios[0].onended?.()
      await Promise.resolve()
      controller.stop()
      await Promise.resolve()
      expect(controller.paused.value).toBe(false)
      expect(controller.active.value).toBe(false)
      expect(complete).not.toHaveBeenCalled()
    } finally { controller.stop() }
  })

  it('resumes the browser queue if an utterance ends while paused', async () => {
    const { result, utterances, synthesis } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => null, config: () => config(['browser'])
    }, result)
    try {
      controller.start()
      utterances[0].onstart?.()
      controller.togglePlayback()
      utterances[0].onend?.()
      await Promise.resolve()
      await Promise.resolve()
      expect(utterances).toHaveLength(1)
      controller.togglePlayback()
      await vi.waitFor(() => expect(utterances).toHaveLength(2))
      expect(synthesis.paused).toBe(false)
      utterances[1].onstart?.()
      expect(controller.currentVerse.value).toBe(2)
      expect(controller.playing.value).toBe(true)
    } finally { controller.stop() }
  })

  it('resumes before browser speech starts without reporting it as playing early', () => {
    const { result, utterances, synthesis } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null, config: () => config(['browser'])
    }, result)
    try {
      controller.start()
      controller.togglePlayback()
      controller.togglePlayback()
      expect(synthesis.paused).toBe(false)
      expect(controller.preparing.value).toBe(true)
      expect(controller.playing.value).toBe(false)
      utterances[0].onstart?.()
      expect(controller.playing.value).toBe(true)
      expect(controller.preparing.value).toBe(false)
    } finally { controller.stop() }
  })

  it('defers URL release when restarting during a pending play attempt', async () => {
    let resolveFirstPlay!: () => void
    const complete = vi.fn()
    const { result, audios, releases } = environment()
    const createAudio = result.createAudio!
    let audioCount = 0
    result.createAudio = () => {
      const created = createAudio()
      if (audioCount === 0) {
        const audio = created.audio as FakeAudio
        audio.play.mockImplementationOnce(
          () => new Promise<void>((resolve) => { resolveFirstPlay = resolve })
        )
      }
      audioCount += 1
      return created
    }
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local']),
      onComplete: complete
    }, result)

    controller.start()
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    controller.start()
    await vi.waitFor(() => expect(releases).toHaveLength(2))

    expect(audios[0].pause).toHaveBeenCalledOnce()
    expect(releases[0]).not.toHaveBeenCalled()
    expect(controller.error.value).toBeNull()
    expect(complete).not.toHaveBeenCalled()

    resolveFirstPlay()
    await vi.waitFor(() => expect(releases[0]).toHaveBeenCalledOnce())
    audios[1].onended?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
    expect(releases[1]).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledOnce()
  })

  it('visibly falls back in the configured order without reaching cloud', async () => {
    const { result, utterances, fetchAudio, audios } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['browser', 'local', 'cloud'])
    }, result)

    controller.start()
    utterances[0].onerror?.({ error: 'synthesis-failed' })
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(1))
    expect(controller.notice.value).toBe('Browser voice failed at verse 1; continuing with Local TTS')
    expect(fetchAudio).toHaveBeenCalledWith('local', 'one', expect.any(AbortSignal))
    expect(fetchAudio.mock.calls.some((call) => call[0] === 'cloud')).toBe(false)
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
  })

  it.each(['interrupted', 'canceled'])('falls back at the current chunk on unexpected browser %s', async (code) => {
    const { result, utterances, fetchAudio, audios } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => 2,
      config: () => config(['browser', 'local'])
    }, result)
    controller.start()
    utterances[0].onstart?.()
    utterances[0].onerror?.({ error: code })
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
    expect(controller.currentVerse.value).toBe(2)
    expect(controller.notice.value).toBe('Browser voice failed at verse 2; continuing with Local TTS')
    expect(fetchAudio).toHaveBeenCalledExactlyOnceWith('local', 'two', expect.any(AbortSignal))
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
  })

  it.each(['interrupted', 'canceled'])('reports a retryable browser-only %s and retries the same chunk', async (code) => {
    const { result, utterances, fetchAudio } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => 2,
      config: () => config(['browser'])
    }, result)
    controller.start()
    utterances[0].onstart?.()
    utterances[0].onerror?.({ error: code })
    await vi.waitFor(() => expect(controller.error.value).toContain('Browser voice failed at verse 2'))
    expect(controller.active.value).toBe(true)
    expect(controller.playing.value).toBe(false)
    controller.retry()
    expect(utterances.map(utterance => utterance.text)).toEqual(['two', 'two'])
    expect(controller.error.value).toBeNull()
    expect(fetchAudio).not.toHaveBeenCalled()
    utterances[1].onend?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
  })

  it.each(['interrupted', 'canceled'])('ignores intentional %s during seek and stop', async (code) => {
    const { result, utterances, fetchAudio, synthesis } = environment()
    synthesis.cancel.mockImplementation(() => utterances.at(-1)?.onerror?.({ error: code }))
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => null,
      config: () => config(['browser', 'local'])
    }, result)
    controller.start()
    utterances[0].onstart?.()
    const lateError = utterances[0].onerror
    controller.next()
    utterances[1].onstart?.()
    lateError?.({ error: code })
    await Promise.resolve()
    expect(controller.currentVerse.value).toBe(2)
    expect(controller.playing.value).toBe(true)
    expect(controller.error.value).toBeNull()
    controller.stop()
    await Promise.resolve()
    expect(controller.active.value).toBe(false)
    expect(controller.error.value).toBeNull()
    expect(fetchAudio).not.toHaveBeenCalled()
  })

  it('surfaces an initial remote playback failure through provider fallback', async () => {
    const { result, audios, releases, fetchAudio } = environment()
    const createAudio = result.createAudio!
    let audioCount = 0
    result.createAudio = () => {
      const created = createAudio()
      if (audioCount === 0) {
        const audio = created.audio as FakeAudio
        audio.play.mockRejectedValueOnce(new Error('playback blocked'))
      }
      audioCount += 1
      return created
    }
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local', 'cloud'])
    }, result)

    controller.start()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(2))
    expect(releases[0]).toHaveBeenCalledOnce()
    expect(controller.notice.value).toBe('Local TTS failed at verse 1; continuing with Cloud TTS')
    expect(fetchAudio.mock.calls.map((call) => call[0])).toEqual(['local', 'cloud'])
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
  })

  it('retains completed verse and chunk credit, but not discarded preparation on mid-verse fallback', async () => {
    const { result, audios } = environment()
    const pending: Array<(blob: Blob) => void> = []
    result.fetchAudio = vi.fn((tier) => tier === 'local'
      ? Promise.resolve(new Blob(['local']))
      : new Promise<Blob>(resolve => { pending.push(resolve) }))
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'a'.repeat(500) + 'b'.repeat(500) + 'c'.repeat(100) }],
      startVerse: () => null,
      config: () => config(['local', 'cloud'])
    }, result)
    try {
      controller.start()
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(1))
      audios[0].onended?.()
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(2))
      audios[0].onended?.()
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(3))
      await vi.waitFor(() => expect(controller.preparedCount.value).toBe(2))
      // Verse one and the first chunk of verse two were played; the remaining local
      // audio is no longer usable after the second chunk's decode failure.
      audios[0].onerror?.()
      await vi.waitFor(() => expect(pending).toHaveLength(1))
      expect(controller.currentVerse.value).toBe(2)
      expect(controller.preparationTarget.value).toBe(2)
      expect(controller.preparedCount.value).toBe(1)
      expect(controller.preparationProgress.value).toBe(50)
      pending[0](new Blob(['cloud chunk two']))
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(4))
      expect(controller.preparedCount.value).toBe(1)
      await vi.waitFor(() => expect(pending).toHaveLength(2))
      pending[1](new Blob(['cloud chunk three']))
      await vi.waitFor(() => expect(controller.preparedCount.value).toBe(2))
      expect(controller.preparationProgress.value).toBe(100)
    } finally {
      controller.stop()
    }
  })

  it('falls back when browser speech stalls', async () => {
    vi.useFakeTimers()
    try {
      const { result, audios, synthesis } = environment()
      const controller = createReadAloudController({
        verses: () => [{ n: 1, text: 'one' }],
        startVerse: () => null,
        config: () => config(['browser', 'local'])
      }, result)

      controller.start()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(synthesis.cancel).toHaveBeenCalled()
      expect(audios).toHaveLength(1)
      expect(controller.notice.value).toBe('Browser voice failed at verse 1; continuing with Local TTS')
      audios[0].onended?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(controller.completed.value).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses, resumes, and aborts pending remote work on stop', async () => {
    const request = { signal: null as AbortSignal | null }
    const { result, audios } = environment()
    result.fetchAudio = vi.fn(async (_provider, _text, signal) => {
      request.signal = signal
      return new Blob(['audio'])
    })
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)

    controller.start()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(1))
    controller.togglePlayback()
    expect(audios[0].pause).toHaveBeenCalledOnce()
    expect(controller.playing.value).toBe(false)
    controller.togglePlayback()
    expect(audios[0].play).toHaveBeenCalledTimes(2)
    controller.stop()
    expect(request.signal?.aborted).toBe(true)
    expect(controller.active.value).toBe(false)
    expect(controller.currentVerse.value).toBeNull()
  })

  it('falls back when generated audio cannot resume', async () => {
    const { result, audios, fetchAudio } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local', 'cloud'])
    }, result)

    controller.start()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(1))
    controller.togglePlayback()
    audios[0].play.mockRejectedValueOnce(new Error('resume failed'))
    controller.togglePlayback()

    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(3))
    expect(controller.notice.value).toBe('Local TTS failed at verse 1; continuing with Cloud TTS')
    expect(fetchAudio.mock.calls.map((call) => call[0])).toEqual(['local', 'cloud'])
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
  })

  it('unlocks synchronously and plays the first verse while later verses remain unresolved', async () => {
    const { result, audios, unlock, releases } = environment()
    const resolvers: Array<() => void> = []
    let activeRequests = 0
    let peakRequests = 0
    result.fetchAudio = vi.fn(() => new Promise<Blob>((resolve) => {
      activeRequests += 1
      peakRequests = Math.max(peakRequests, activeRequests)
      resolvers.push(() => {
        activeRequests -= 1
        resolve(new Blob(['audio'], { type: 'audio/mpeg' }))
      })
    }))
    const controller = createReadAloudController({
      verses: () => [
        { n: 1, text: 'one' }, { n: 2, text: 'two' },
        { n: 3, text: 'three' }, { n: 4, text: 'four' },
        { n: 5, text: 'five' }
      ],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)

    controller.start()
    expect(audios).toHaveLength(1)
    expect(unlock).toHaveBeenCalledOnce()
    expect(unlock.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(result.fetchAudio).mock.invocationCallOrder[0]!)
    expect(result.fetchAudio).toHaveBeenCalledTimes(2)
    expect(controller.preparationTarget.value).toBe(5)
    expect(audios[0].play).not.toHaveBeenCalled()

    resolvers[0]!()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
    expect(result.fetchAudio).toHaveBeenCalledTimes(3)
    expect(controller.preparing.value).toBe(false)
    expect(controller.preparedCount.value).toBe(1)
    expect(controller.preparationProgress.value).toBe(20)
    expect(peakRequests).toBe(2)
    expect(audios).toHaveLength(1)
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.preparing.value).toBe(true))
    expect(audios[0].play).toHaveBeenCalledOnce()
    controller.stop()
    expect(releases[0]).toHaveBeenCalledOnce()
    for (const resolve of resolvers) resolve()
  })

  it('retries a failed background prefetch when the verse reaches the playhead', async () => {
    const { result, audios } = environment()
    const attempts = new Map<string, number>()
    result.fetchAudio = vi.fn(async (_provider, text) => {
      const attempt = (attempts.get(text) ?? 0) + 1
      attempts.set(text, attempt)
      if (text === 'five' && attempt === 1) throw new Error('transient provider failure')
      return new Blob([text], { type: 'audio/mpeg' })
    })
    const controller = createReadAloudController({
      verses: () => [
        { n: 1, text: 'one' }, { n: 2, text: 'two' },
        { n: 3, text: 'three' }, { n: 4, text: 'four' },
        { n: 5, text: 'five' }
      ],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)

    controller.start()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(1))
    audios[0]!.onended?.()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(2))
    audios[0]!.onended?.()
    await vi.waitFor(() => expect(attempts.get('five')).toBe(1))
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(3))
    audios[0]!.onended?.()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(4))
    audios[0]!.onended?.()
    await vi.waitFor(() => expect(attempts.get('five')).toBe(2))
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(5))
    audios[0]!.onended?.()

    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
    expect(controller.error.value).toBeNull()
  })

  it('replays the retained previous verse without another synthesis request', async () => {
    const { result, audios, fetchAudio, releases } = environment()
    const controller = createReadAloudController({
      verses: () => [
        { n: 1, text: 'one' }, { n: 2, text: 'two' },
        { n: 3, text: 'three' }, { n: 4, text: 'four' }
      ],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)

    controller.start()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(1))
    audios[0]!.onended?.()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(2))
    expect(controller.canPrevious.value).toBe(true)
    controller.previous()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(3))

    expect(fetchAudio.mock.calls.filter((call) => call[1] === 'one')).toHaveLength(1)
    expect(releases[1]).toHaveBeenCalledOnce()
    expect(controller.currentVerse.value).toBe(1)
    controller.stop()
  })

  it('does not let a later synthesis failure prevent or interrupt ready audio', async () => {
    const { result, audios } = environment()
    result.fetchAudio = vi.fn(async (_provider, text) => {
      if (text === 'two') throw new ApiError(503, { error: 'private provider details' })
      return new Blob(['audio'])
    })
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)

    controller.start()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
    expect(controller.error.value).toBeNull()
    expect(controller.playing.value).toBe(true)
    expect(audios[0].pause).not.toHaveBeenCalled()
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.error.value).toContain('HTTP 503'))
    expect(controller.error.value).toContain('verse 2')
    expect(controller.error.value).not.toContain('private')
    expect(controller.completed.value).toBe(false)
    controller.stop()
  })

  it.each(['reject', 'throw', 'resume', 'foreign'] as const)('recovers from NotAllowedError (%s) without refetching or falling back', async (mode) => {
    const { result, audios, releases, fetchAudio } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local', 'cloud'])
    }, result)
    controller.start()
    const blocked = new DOMException('secret browser diagnostic', 'NotAllowedError')
    if (mode === 'resume') {
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
      controller.togglePlayback()
      audios[0].play.mockRejectedValueOnce(blocked)
      controller.togglePlayback()
    } else if (mode === 'foreign') {
      audios[0].play.mockRejectedValueOnce({ name: 'NotAllowedError', message: 'secret browser diagnostic' })
    } else if (mode === 'throw') {
      audios[0].play.mockImplementationOnce(() => { throw blocked })
    } else {
      audios[0].play.mockRejectedValueOnce(blocked)
    }
    await vi.waitFor(() => expect(controller.needsAudioGesture.value).toBe(true))
    expect(controller.error.value).toBeNull()
    expect(controller.notice.value).toBeNull()
    expect(controller.playing.value).toBe(false)
    expect(releases[0]).not.toHaveBeenCalled()
    const attempts = audios[0].play.mock.calls.length
    // A second denial must keep recovery available, including synchronous throws.
    audios[0].play.mockImplementationOnce(() => { throw blocked })
    controller.recoverAudio()
    expect(audios[0].play).toHaveBeenCalledTimes(attempts + 1)
    expect(controller.needsAudioGesture.value).toBe(true)
    controller.togglePlayback()
    expect(audios[0].play).toHaveBeenCalledTimes(attempts + 2)
    await vi.waitFor(() => expect(controller.needsAudioGesture.value).toBe(false))
    expect(controller.playing.value).toBe(true)
    expect(fetchAudio).toHaveBeenCalledOnce()
    expect(audios).toHaveLength(1)
    audios[0].onended?.()
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
    expect(releases[0]).toHaveBeenCalledOnce()
  })

  it('clears blocked playback on stop and ignores a late rejection after restarting at another verse', async () => {
    const { result, audios, releases, dispose } = environment()
    let rejectPlay!: (failure: Error) => void
    let startVerse = 1
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => startVerse,
      config: () => config(['local'])
    }, result)
    controller.start()
    audios[0].play.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectPlay = reject }))
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
    startVerse = 2
    controller.start()
    await vi.waitFor(() => expect(audios[1].play).toHaveBeenCalledOnce())
    rejectPlay(new DOMException('blocked', 'NotAllowedError'))
    await vi.waitFor(() => expect(releases[0]).toHaveBeenCalledOnce())
    expect(controller.needsAudioGesture.value).toBe(false)
    expect(controller.currentVerse.value).toBe(2)
    controller.togglePlayback()
    audios[1].play.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'))
    controller.togglePlayback()
    await vi.waitFor(() => expect(controller.needsAudioGesture.value).toBe(true))
    controller.stop()
    controller.recoverAudio()
    expect(audios[1].play).toHaveBeenCalledTimes(2)
    expect(controller.needsAudioGesture.value).toBe(false)
    expect(dispose).toHaveBeenCalledTimes(2)
    expect(releases[1]).toHaveBeenCalledOnce()
    expect(controller.completed.value).toBe(false)
  })

  it.each([
    [new DOMException('token=secret', 'NotSupportedError'), 'audio format is not supported'],
    [new DOMException('token=secret', 'AbortError'), 'was interrupted'],
    [new TypeError('https://secret@example.com'), 'network request failed'],
    [new Error('token=secret'), 'remote playback failed unexpectedly'],
    ['secret', 'Generated audio could not be played']
  ])('reports a safe playback cause for %s', async (failure, expected) => {
    const { result, audios } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 9, text: 'nine' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)
    controller.start()
    audios[0].play.mockRejectedValueOnce(failure)
    await vi.waitFor(() => expect(controller.error.value).not.toBeNull())
    expect(controller.error.value?.toLowerCase()).toContain(expected.toLowerCase())
    expect(controller.error.value).not.toContain('secret')
    expect(controller.needsAudioGesture.value).toBe(false)
    controller.stop()
  })

  it.each([[2, 'download failed'], [3, 'could not be decoded'], [4, 'format is not supported']] as const)('reports media error code %s safely', async (code, expected) => {
    const { result, audios } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)
    controller.start()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
    audios[0].error = { code }
    audios[0].onerror?.()
    await vi.waitFor(() => expect(controller.error.value).toContain(expected))
    controller.stop()
  })

  it('does not allocate audio or synthesize for an empty chapter or disabled configuration', () => {
    const { result, audios, fetchAudio } = environment()
    for (const [verses, order] of [
      [[], ['local']], [[{ n: 1, text: 'one' }], []]
    ] as const) {
      const controller = createReadAloudController({
        verses: () => verses,
        startVerse: () => -1,
        config: () => config([...order])
      }, result)
      controller.start()
      expect(controller.active.value).toBe(false)
    }
    expect(audios).toHaveLength(0)
    expect(fetchAudio).not.toHaveBeenCalled()
  })

  it('reports a tier and verse without exposing provider response bodies', async () => {
    const { result } = environment()
    result.fetchAudio = vi.fn(async () => {
      throw new ApiError(502, { error: 'secret upstream response body' })
    })
    const controller = createReadAloudController({
      verses: () => [{ n: 7, text: 'seven' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)

    controller.start()
    await vi.waitFor(() => expect(controller.error.value).not.toBeNull())
    expect(controller.error.value).toContain('Local TTS failed at verse 7')
    expect(controller.error.value).toContain('HTTP 502')
    expect(controller.error.value).not.toContain('secret upstream response body')
  })

  it.each([
    [null, 1], [1, 1], [17, 17], [31, 31],
    [0, 1], [-1, 1], [32, 1], [1.5, 1], [NaN, 1]
  ])('queues the chapter tail for start %s (invalid selections fall back to verse 1)', (selected, start) => {
    const { result } = environment()
    result.fetchAudio = vi.fn(() => new Promise<Blob>(() => {}))
    const controller = createReadAloudController({
      verses: () => Array.from({ length: 31 }, (_, index) => ({ n: index + 1, text: String(index + 1) })),
      startVerse: () => selected,
      config: () => config(['local'])
    }, result)

    controller.start()
    expect(controller.preparationTarget.value).toBe(31 - start + 1)
    expect(controller.currentVerse.value).toBe(start)
    expect(controller.canPrevious.value).toBe(false)
    expect(controller.preparedCount.value).toBe(0)
    expect(controller.playing.value).toBe(false)
    controller.stop()
  })

  it('plays every queued verse through the chapter end despite later selection and input changes', async () => {
    const { result, fetchAudio, audios } = environment()
    let verses = Array.from({ length: 31 }, (_, index) => ({ n: index + 1, text: String(index + 1) }))
    let selected = 17
    const controller = createReadAloudController({
      verses: () => verses,
      startVerse: () => selected,
      config: () => config(['local'])
    }, result)
    controller.start()
    verses[16]!.text = 'changed after starting'
    verses = []
    selected = 31
    for (let verse = 17; verse <= 31; verse += 1) {
      await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledTimes(verse - 16))
      expect(controller.currentVerse.value).toBe(verse)
      expect(controller.preparationTarget.value).toBe(15)
      audios[0].onended?.()
    }
    await vi.waitFor(() => expect(controller.completed.value).toBe(true))
    expect(fetchAudio.mock.calls.map((call) => call[1])).toEqual(
      Array.from({ length: 15 }, (_, index) => String(index + 17))
    )
    expect(controller.preparedCount.value).toBe(15)
    expect(controller.preparationProgress.value).toBe(100)
    controller.stop()
  })

  it('times out a request that ignores abort, retries the failed verse, and ignores its late success', async () => {
    vi.useFakeTimers()
    const { result, audios } = environment()
    let resolveStalled!: (blob: Blob) => void
    const fetchAudio = vi.fn<ReadAloudEnvironment['fetchAudio']>()
      .mockResolvedValueOnce(new Blob(['first']))
      .mockImplementationOnce(() => new Promise<Blob>((resolve) => { resolveStalled = resolve }))
      .mockResolvedValue(new Blob(['retried']))
    result.fetchAudio = fetchAudio
    const controller = createReadAloudController({
      verses: () => [{ n: 7, text: 'seven' }, { n: 8, text: 'eight' }],
      startVerse: () => 7,
      config: () => config(['local'])
    }, result)
    try {
      controller.start()
      await vi.advanceTimersByTimeAsync(0)
      audios[0].onended?.()
      await vi.advanceTimersByTimeAsync(89_999)
      expect(controller.preparing.value).toBe(true)
      expect(controller.playing.value).toBe(false)
      expect(controller.error.value).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(controller.error.value).toContain('Local TTS failed at verse 8: audio request timed out after 90 seconds')
      expect(fetchAudio.mock.calls[1]![2].aborted).toBe(true)
      expect(controller.preparing.value).toBe(false)
      expect(controller.active.value).toBe(true)
      expect(controller.completed.value).toBe(false)

      controller.togglePlayback()
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchAudio.mock.calls.map((call) => call[1])).toEqual(['seven', 'eight', 'eight'])
      expect(controller.currentVerse.value).toBe(8)
      expect(controller.error.value).toBeNull()
      expect(audios[0].play).toHaveBeenCalledTimes(2)
      expect(controller.preparedCount.value).toBe(2)
      resolveStalled(new Blob(['late']))
      await vi.advanceTimersByTimeAsync(0)
      expect(audios[0].play).toHaveBeenCalledTimes(2)
      expect(controller.preparedCount.value).toBe(2)
      audios[0].onended?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(controller.completed.value).toBe(true)
    } finally {
      controller.stop()
      vi.useRealTimers()
    }
  })

  it('times out an unfinished audio body even after HTTP 200 headers arrive', async () => {
    vi.useFakeTimers()
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller
        controller.enqueue(new Uint8Array([1, 2, 3]))
        // Deliberately never end the body or react to the request's abort signal.
      }
    }), { status: 200, headers: { 'content-type': 'audio/mpeg' } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
    const { result, audios } = environment()
    result.fetchAudio = (provider, text, signal) => api.ttsSpeech(provider, text, signal)
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)
    try {
      controller.start()
      await vi.advanceTimersByTimeAsync(38_300)
      expect(response.bodyUsed).toBe(true)
      expect(controller.preparedCount.value).toBe(0)
      expect(controller.preparing.value).toBe(true)
      expect(controller.error.value).toBeNull()
      await vi.advanceTimersByTimeAsync(51_700)
      expect(controller.error.value).toContain('timed out after 90 seconds')
      expect(controller.preparing.value).toBe(false)
      expect(audios[0].play).not.toHaveBeenCalled()
    } finally {
      stream.close()
      controller.stop()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it.each([
    [new ApiError(503, { error: 'secret ingress body' }), 'HTTP 503'],
    [new ApiError(502, {}), 'HTTP 502'],
    [new TypeError('secret network details'), 'network request failed'],
    ['invalid rejection', 'remote playback failed unexpectedly']
  ])('surfaces a rejected foreground request and retries the same verse: %s', async (failure, expected) => {
    const { result, audios } = environment()
    const fetchAudio = vi.fn<ReadAloudEnvironment['fetchAudio']>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(new Blob(['audio']))
    result.fetchAudio = fetchAudio
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }],
      startVerse: () => 2,
      config: () => config(['local'])
    }, result)
    controller.start()
    await vi.waitFor(() => expect(controller.error.value).toContain(expected))
    expect(controller.error.value).not.toContain('secret')
    expect(controller.preparing.value).toBe(false)
    expect(controller.playing.value).toBe(false)
    expect(audios[0].play).not.toHaveBeenCalled()
    controller.retry()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
    expect(fetchAudio.mock.calls.map((call) => call[1])).toEqual(['two', 'two'])
    expect(controller.error.value).toBeNull()
    controller.stop()
  })

  it('releases cancelled prefetch slots even when requests never acknowledge abort', async () => {
    const { result, audios } = environment()
    const fetchAudio = vi.fn<ReadAloudEnvironment['fetchAudio']>()
      .mockRejectedValueOnce(new ApiError(503, {}))
      .mockImplementationOnce(() => new Promise<Blob>(() => {}))
      .mockResolvedValue(new Blob(['retry']))
    result.fetchAudio = fetchAudio
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }, { n: 2, text: 'two' }, { n: 3, text: 'three' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)
    controller.start()
    await vi.waitFor(() => expect(controller.error.value).toContain('HTTP 503'))
    expect(fetchAudio.mock.calls[1]![2].aborted).toBe(true)
    controller.retry()
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
    expect(controller.currentVerse.value).toBe(1)
    controller.stop()
  })

  it('keeps preparing until play resolves, and until browser speech actually starts', async () => {
    const { result, audios, utterances } = environment()
    const controller = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['local'])
    }, result)
    controller.start()
    let resolvePlay!: () => void
    audios[0].play.mockImplementationOnce(() => new Promise<void>((resolve) => { resolvePlay = resolve }))
    await vi.waitFor(() => expect(audios[0].play).toHaveBeenCalledOnce())
    expect(controller.preparing.value).toBe(true)
    expect(controller.playing.value).toBe(false)
    resolvePlay()
    await vi.waitFor(() => expect(controller.playing.value).toBe(true))
    expect(controller.preparing.value).toBe(false)
    controller.stop()

    const browser = createReadAloudController({
      verses: () => [{ n: 1, text: 'one' }],
      startVerse: () => null,
      config: () => config(['browser'])
    }, result)
    browser.start()
    expect(browser.preparing.value).toBe(true)
    expect(browser.playing.value).toBe(false)
    utterances[0].onstart?.()
    expect(browser.preparing.value).toBe(false)
    expect(browser.playing.value).toBe(true)
    browser.stop()
  })
})
