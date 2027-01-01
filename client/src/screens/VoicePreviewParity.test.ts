// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import ReadScreen from './ReadScreen.vue'
import SettingsScreen from './SettingsScreen.vue'
import { useLibrary } from '../stores/library'
import { useReader } from '../stores/reader'
import { useSettings } from '../stores/settings'
import { useTtsProvider } from '../stores/ttsProvider'
import { api, type TtsTier } from '../services/api'
import { pathologicalModule } from '../test/fixtures/moduleInfo'

vi.mock('../services/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/db')>()),
  legacyPersonalData: vi.fn(async () => ({ notes: [], highlights: [] }))
}))

class Utterance {
  voice: SpeechSynthesisVoice | null = null
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  constructor(readonly text: string) {}
}

class SampleAudio {
  src = ''
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  play = vi.fn(async () => undefined)
  pause = vi.fn()
  load = vi.fn()
  removeAttribute = vi.fn()
}

describe('Settings and Reader voice parity', () => {
  beforeEach(() => {
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    vi.stubGlobal('Audio', SampleAudio)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:voice-parity')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
    document.body.innerHTML = ''
  })

  const chosen = { voiceURI: 'chosen-voice', name: 'Chosen voice', lang: 'en', localService: true, default: false }
  const deviceDefault = { voiceURI: 'default-voice', name: 'Default voice', lang: 'en', localService: true, default: true }
  const scenarios: { preference: string | null; available: boolean; order: TtsTier[]; expected: 'chosen' | 'local' | 'default' | 'disabled' }[] = [
    { preference: chosen.voiceURI, available: true, order: ['local', 'browser'], expected: 'chosen' },
    { preference: chosen.voiceURI, available: true, order: ['browser'], expected: 'chosen' },
    { preference: null, available: true, order: ['local', 'browser'], expected: 'local' },
    { preference: chosen.voiceURI, available: false, order: ['local', 'browser'], expected: 'local' },
    { preference: null, available: true, order: ['browser'], expected: 'default' },
    { preference: chosen.voiceURI, available: false, order: ['browser'], expected: 'default' },
    { preference: chosen.voiceURI, available: true, order: [], expected: 'disabled' }
  ]

  it.each(scenarios)('uses $expected with preference=$preference available=$available order=$order', async ({ preference, available, order, expected }) => {
    const utterances: Utterance[] = []
    vi.stubGlobal('speechSynthesis', {
      paused: false,
      cancel: vi.fn(),
      getVoices: () => available ? [deviceDefault, chosen] : [deviceDefault],
      speak(utterance: Utterance) {
        utterances.push(utterance)
        utterance.onstart?.()
      }
    })
    const speech = vi.spyOn(api, 'ttsSpeech').mockReturnValue(new Promise<Blob>(() => {}))
    const savePreferences = vi.spyOn(api, 'savePreferences')
    const saveTts = vi.spyOn(api, 'saveTtsConfig')
    const pinia = createPinia()
    const settings = useSettings(pinia)
    settings.browserVoiceURI = preference
    const config = useTtsProvider(pinia)
    config.ready = true
    config.config = {
      order: [...order], remoteAudioCacheSize: 4, cloud: null,
      local: order.includes('local') ? {
        provider: 'openai-compatible', baseUrl: 'http://tts.example/v1',
        model: 'kokoro', voice: 'af_heart', hasApiKey: false
      } : null
    }
    useLibrary(pinia).modules = [{ ...pathologicalModule, name: 'KJV', installed: true }]
    const reader = useReader(pinia)
    reader.ready = true
    reader.moduleName = 'KJV'
    reader.book = 'John'
    reader.chapter = 1
    reader.books = [{ code: 'John', name: 'John', chapters: 21, section: 'nt' }]
    const chapterText = 'In the beginning was the Word.'
    const sampleText = 'In the beginning God created the heaven and the earth.'
    reader.data = {
      module: 'KJV', book: 'John', bookName: 'John', chapter: 1,
      verses: [{ n: 1, text: chapterText, notes: [], crossReferences: [], segments: [{ kind: 'text', text: chapterText }] }]
    }

    function expectSpeech(text: string, module?: string) {
      if (expected === 'disabled') {
        expect(speech).not.toHaveBeenCalled()
        expect(utterances).toHaveLength(0)
      } else if (expected === 'local') {
        expect(utterances).toHaveLength(0)
        if (module) expect(speech).toHaveBeenCalledExactlyOnceWith('local', text, expect.any(AbortSignal), module, {
          module, book: 'John', chapter: 1, verse: 1, chunk: 0
        })
        else expect(speech).toHaveBeenCalledExactlyOnceWith('local', text, expect.any(AbortSignal))
      } else {
        expect(speech).not.toHaveBeenCalled()
        expect(utterances).toHaveLength(1)
        expect(utterances[0]).toMatchObject({ text, voice: expected === 'chosen' ? chosen : null })
        utterances[0]!.onend?.()
      }
    }

    const preview = mount(SettingsScreen, { global: { plugins: [pinia] } })
    try {
      await flushPromises()
      if (expected === 'disabled') {
        expect(preview.get<HTMLButtonElement>('#tts-test-voice').element.disabled).toBe(true)
        expect(preview.get<HTMLButtonElement>('button.hear-verse').element.disabled).toBe(true)
      }
      await preview.get('#tts-test-voice').trigger('click')
      expectSpeech(sampleText)
      await flushPromises()
      if (expected === 'chosen' || expected === 'default') expect(preview.text()).toContain('Voice sample complete')
      expect(reader.data?.verses[0]?.text).toBe(chapterText)
      expect(reader.selectedVerse).toBeNull()
      expect(settings.browserVoiceURI).toBe(preference)
      expect(config.config.order).toEqual(order)
      expect(savePreferences).not.toHaveBeenCalled()
      expect(saveTts).not.toHaveBeenCalled()
    } finally {
      preview.unmount()
    }
    utterances.length = 0
    speech.mockClear()

    const read = mount(ReadScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    try {
      if (expected === 'disabled') expect(read.get<HTMLButtonElement>('button.listen').element.disabled).toBe(true)
      await read.get('button.listen').trigger('click')
      expectSpeech(chapterText, 'KJV')
    } finally {
      read.unmount()
    }
  })
})
