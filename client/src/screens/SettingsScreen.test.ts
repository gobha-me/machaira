// @vitest-environment happy-dom

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createSSRApp, h } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type DiscoveredModel, type EmbeddingProviderConfig, type ProviderDiscoveryResult, type TtsCacheUsage, type TtsConfig } from '../services/api'
import { useTtsProvider } from '../stores/ttsProvider'
import SettingsScreen from './SettingsScreen.vue'
import { semanticStatusCases } from '../test/fixtures/semanticStatus'
import { useSemanticIndex } from '../stores/semanticIndex'
import { useSttProvider } from '../stores/sttProvider'
import { useUi } from '../stores/ui'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { useAuth } from '../stores/auth'
import { useReadingPlan } from '../stores/readingPlan'
import { pathologicalModule } from '../test/fixtures/moduleInfo'

vi.mock('../services/db', () => ({
  exportAll: vi.fn(),
  legacyImportComplete: vi.fn(() => false),
  legacyPersonalData: vi.fn(async () => ({ notes: [], highlights: [] })),
  markLegacyImportComplete: vi.fn()
}))

const providerControlIds = [
  'tts-browser-priority',
  'tts-local-priority',
  'tts-local-base-url',
  'tts-local-model',
  'tts-local-voice',
  'tts-local-api-key',
  'tts-cloud-priority',
  'tts-cloud-provider',
  'tts-cloud-base-url',
  'tts-cloud-model',
  'tts-cloud-voice',
  'tts-cloud-api-key',
  'tts-remote-audio-cache-size',
  'stt-browser-priority',
  'stt-local-priority',
  'stt-local-base-url',
  'stt-local-model',
  'stt-local-api-key',
  'stt-cloud-priority',
  'stt-cloud-provider',
  'stt-cloud-base-url',
  'stt-cloud-model',
  'stt-cloud-api-key',
  'study-provider-kind',
  'study-provider-base-url',
  'study-provider-model',
  'study-provider-api-key',
  'embedding-provider-kind',
  'embedding-provider-base-url',
  'embedding-provider-model',
  'embedding-provider-batch-size',
  'embedding-provider-api-key'
]

const ordinaryAutofillTargets = [
  'tts-local-base-url',
  'tts-local-model',
  'tts-local-voice',
  'tts-cloud-base-url',
  'tts-cloud-model',
  'tts-cloud-voice',
  'stt-local-base-url',
  'stt-local-model',
  'stt-cloud-base-url',
  'stt-cloud-model',
  'study-provider-base-url',
  'study-provider-model',
  'embedding-provider-base-url',
  'embedding-provider-model'
]

const secretIds = [
  'tts-local-api-key',
  'tts-cloud-api-key',
  'stt-local-api-key',
  'stt-cloud-api-key',
  'study-provider-api-key',
  'embedding-provider-api-key'
]

function controlTag(html: string, id: string): string {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = html.match(new RegExp(`<(?:input|select)[^>]*\\sid="${escaped}"[^>]*>`, 'g')) ?? []
  expect(matches, `${id} should identify exactly one form control`).toHaveLength(1)
  return matches[0]!
}

function discoveredModel(id: string, name: string): DiscoveredModel {
  return { id, name, compatibility: 'confirmed', capabilities: ['tts'] }
}

function discoveryResult(
  models: DiscoveredModel[],
  voices: { id: string; name: string }[]
): ProviderDiscoveryResult {
  return {
    supported: true,
    source: 'venice',
    cached: false,
    fetchedAt: 1,
    truncated: false,
    models,
    voices
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function authenticatedPinia(role: 'admin' | 'member') {
  const pinia = createPinia()
  useAuth(pinia).$patch({ state: 'authenticated', user: {
    id: role, username: 'Reader', role, mustChangePassword: false, setupCompleted: true
  } })
  return pinia
}

async function mountSettings(ttsConfig?: TtsConfig, role: 'admin' | 'member' = 'member'): Promise<VueWrapper> {
  const pinia = role === 'admin' ? authenticatedPinia(role) : createPinia()
  if (ttsConfig) useTtsProvider(pinia).$patch({ config: ttsConfig, ready: true })
  const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
  await flushPromises()
  return wrapper
}

async function selectOpenOption(wrapper: VueWrapper, inputId: string, query: string): Promise<void> {
  const input = wrapper.get(inputId)
  await input.trigger('focus')
  await input.setValue(query)
  const option = wrapper.findAll('[role="option"]').find((candidate) => candidate.text().includes(query))
  expect(option, `expected a discovery option matching ${query}`).toBeDefined()
  await option!.trigger('mousedown')
}

it('places translation, reading plan and library controls before the advanced provider group without restricting preferences', async () => {
  vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  const pinia = authenticatedPinia('admin')
  const settings = useSettings(pinia)
  const plan = useReadingPlan(pinia)
  plan.loaded = true
  useLibrary(pinia).modules = [{ ...pathologicalModule, name: 'KJV', installed: true }]
  const setModule = vi.spyOn(settings, 'setDefaultModule')
  const toggle = vi.spyOn(plan, 'toggle').mockImplementation(() => {})
  const wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
  try {
    await flushPromises()
    const heading = getByRole(wrapper.element, 'heading', { name: 'Advanced providers' })
    const translation = wrapper.get('[aria-label="Default translation"]')
    const enabled = getByRole(wrapper.element, 'switch', { name: 'Bible in a year' })
    const library = wrapper.findAll('.section-label').find(label => label.text() === 'Library & data')!.element
    for (const element of [translation.element, enabled, library]) {
      expect(element.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    for (const id of ['#tts-local-model', '#stt-local-model', '#study-provider-model', '#embedding-provider-model']) {
      expect(heading.compareDocumentPosition(wrapper.get(id).element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    await translation.setValue('KJV')
    expect(setModule).toHaveBeenCalledWith('KJV')
    expect(settings.defaultModuleName).toBe('KJV')
    await userEvent.setup().click(enabled)
    expect(toggle).toHaveBeenCalledOnce()
  } finally {
    wrapper.unmount()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  }
})

it.each([
  { name: 'WEB is visible', webInstalled: true, webVisible: true, genevaInstalled: true, expected: 'Automatic (WEB)' },
  { name: 'WEB is hidden', webInstalled: true, webVisible: false, genevaInstalled: true, expected: 'Automatic (Geneva 1599)' },
  { name: 'WEB is not installed', webInstalled: false, webVisible: false, genevaInstalled: true, expected: 'Automatic (Geneva 1599)' },
  { name: 'no translation is visible', webInstalled: true, webVisible: false, genevaInstalled: false, expected: 'Automatic' }
])('labels Automatic when $name', async ({ webInstalled, webVisible, genevaInstalled, expected }) => {
  const deploymentProviders = vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  const pinia = createPinia()
  const settings = useSettings(pinia)
  useLibrary(pinia).modules = [
    { ...pathologicalModule, id: 'geneva', name: 'enggnv1599eb', description: 'Geneva Bible', installed: genevaInstalled },
    { ...pathologicalModule, id: 'web', name: 'WEB', abbreviation: 'WEB', installed: webInstalled, visible: webVisible }
  ]
  const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
  try {
    await flushPromises()
    const select = wrapper.get<HTMLSelectElement>('[aria-label="Default translation"]')
    const automatic = select.get('option[value=""]')
    expect(automatic.text()).toBe(expected)
    expect(select.attributes('title')).toBe(expected)
    expect(select.element.value).toBe('')

    if (genevaInstalled) {
      await select.setValue('enggnv1599eb')
      expect(automatic.text()).toBe(expected)
      expect(select.attributes('title')).toBe('Geneva 1599 — Geneva Bible')
    }

    if (!webVisible) {
      settings.defaultModuleName = 'WEB'
      await flushPromises()
      expect(select.element.value).toBe('')
      expect(select.attributes('title')).toBe(expected)
    }
  } finally {
    wrapper.unmount()
    deploymentProviders.mockRestore()
  }
})

it('offers the four font options and previews the selected face without forcing a choice', async () => {
  vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  const pinia = createPinia()
  const settings = useSettings(pinia)
  const wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
  try {
    const options = getByRole(wrapper.element, 'group', { name: 'Reader font' })
    const user = userEvent.setup()
    for (const [label, value] of [['Atkinson Hyperlegible', 'atkinson'], ['OpenDyslexic', 'opendyslexic'], ['Lexend', 'lexend'], ['Default', null]] as const) {
      const button = getByRole(options, 'button', { name: label })
      await user.click(button)
      expect(settings.readerFont ?? null).toBe(value)
      expect(button.getAttribute('aria-pressed')).toBe('true')
      expect(wrapper.get<HTMLElement>('[aria-pressed="true"] ~ .font-sample').element.style.fontFamily).toContain(value ? label : 'Newsreader')
    }
  } finally { wrapper.unmount(); vi.restoreAllMocks() }
})

describe('reading font comparison', () => {
  const verse = 'Your word is a lamp to my feet, and a light for my path.'
  const chosen = { voiceURI: 'member-voice', name: 'Member voice', lang: 'en-US', localService: true, default: false }
  class Utterance {
    voice: SpeechSynthesisVoice | null = null
    onstart: (() => void) | null = null
    onend: (() => void) | null = null
    constructor(readonly text: string) {}
  }

  it('shows all four faces on the same verse and applies the selected font immediately', async () => {
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    const pinia = createPinia()
    const settings = useSettings(pinia)
    settings.textScale = 1.3
    settings.extraSpacing = true
    const wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    try {
      const group = getByRole(wrapper.element, 'group', { name: 'Reader font' })
      const cards = getAllByRole(group, 'button')
      expect(cards).toHaveLength(4)
      for (const [name, family, value] of [
        ['Default', 'Newsreader', null],
        ['Atkinson Hyperlegible', 'Atkinson Hyperlegible', 'atkinson'],
        ['OpenDyslexic', 'OpenDyslexic', 'opendyslexic'],
        ['Lexend', 'Lexend', 'lexend']
      ] as const) {
        const card = getByRole(group, 'button', { name })
        const presentation = card.parentElement!
        const sample = presentation.querySelector<HTMLElement>('.font-sample')!
        expect(sample?.textContent?.trim()).toBe(verse)
        expect(sample.style.fontFamily).toContain(family)
        expect(sample.style.fontSize).toBe('26px')
        expect(sample.style.letterSpacing).toBe('0.03em')
        expect(sample.style.wordSpacing).toBe('0.12em')
        await userEvent.setup().click(card)
        expect(settings.readerFont ?? null).toBe(value)
        expect(cards.filter(button => button.getAttribute('aria-pressed') === 'true')).toEqual([card])
        expect(presentation.textContent).toContain('Selected')
        expect(presentation.textContent).toContain('✓')
        expect(cards.filter(button => button.parentElement?.textContent?.includes('Selected'))).toEqual([card])
      }
    } finally { wrapper.unmount(); vi.restoreAllMocks() }
  })

  it.each([
    { preference: chosen.voiceURI, expected: chosen },
    { preference: null, expected: null },
    { preference: 'unavailable', expected: null }
  ])('speaks the comparison verse with $preference, or the browser default', async ({ preference, expected }) => {
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    const utterances: Utterance[] = []
    const cancel = vi.fn()
    vi.stubGlobal('speechSynthesis', {
      paused: false, cancel, getVoices: () => [chosen],
      speak(utterance: Utterance) {
        utterances.push(utterance)
        utterance.onstart?.()
      }
    })
    const remote = vi.spyOn(api, 'ttsSpeech').mockRejectedValue(new Error('Unexpected provider request'))
    const pinia = createPinia()
    useSettings(pinia).browserVoiceURI = preference
    // A browser-only order uses the device default when the saved voice is unavailable.
    useTtsProvider(pinia).ready = true
    useTtsProvider(pinia).config = {
      order: ['browser'], remoteAudioCacheSize: 4, cloud: null,
      local: { provider: 'openai-compatible', baseUrl: 'http://tts.example/v1', model: 'kokoro', voice: 'af_heart', hasApiKey: false }
    }
    const wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    try {
      const hear = getByRole(wrapper.element, 'button', { name: 'Hear this verse' })
      expect(hear.tagName).toBe('BUTTON')
      await userEvent.setup().click(hear)
      await flushPromises()
      expect(utterances.map(({ text, voice }) => ({ text, voice }))).toEqual([{ text: verse, voice: expected }])
      expect(remote).not.toHaveBeenCalled()
      await userEvent.setup().click(getByRole(wrapper.element, 'button', { name: 'Stop sample' }))
      expect(cancel).toHaveBeenCalled()
      expect(getByRole(wrapper.element, 'button', { name: 'Hear this verse' })).toBe(hear)
      await userEvent.setup().click(hear)
      await flushPromises()
      utterances.at(-1)!.onend?.()
      await flushPromises()
      expect(getByRole(wrapper.element, 'button', { name: 'Hear this verse' })).toBe(hear)
      expect(utterances).toHaveLength(2)
    } finally { wrapper.unmount(); vi.unstubAllGlobals(); vi.restoreAllMocks() }
  })
})

describe('Settings theme controls', () => {
  it('updates the pressed state of both theme buttons after choosing Ink', async () => {
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    const wrapper = await mountSettings()
    try {
      const themeButtons = wrapper.findAll('button').filter((button) => ['Paper', 'Ink'].includes(button.text()))
      expect(themeButtons.map((button) => [button.text(), button.attributes('aria-pressed')])).toEqual([
        ['Paper', 'true'], ['Ink', 'false']
      ])
      await themeButtons.find((button) => button.text() === 'Ink')!.trigger('click')
      expect(themeButtons.map((button) => [button.text(), button.attributes('aria-pressed')])).toEqual([
        ['Paper', 'false'], ['Ink', 'true']
      ])
    } finally {
      wrapper.unmount()
      vi.restoreAllMocks()
    }
  })
})

it('lets readers change typography alongside the existing text size and spacing controls', async () => {
  const deploymentProviders = vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  const pinia = createPinia()
  const settings = useSettings(pinia)
  const wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
  try {
    await flushPromises()
    const user = userEvent.setup()
    const lineHeight = getByRole(document.body, 'combobox', { name: 'Line height' })
    const lineWidth = getByRole(document.body, 'combobox', { name: 'Maximum line width' })
    const layout = getByRole(document.body, 'combobox', { name: 'Verse layout' })
    const decrease = getByRole(document.body, 'button', { name: 'Decrease scripture text size' })
    const increase = getByRole(document.body, 'button', { name: 'Increase scripture text size' })
    const spacing = getByRole(document.body, 'switch', { name: 'Extra letter and word spacing' })

    expect(lineHeight).toHaveProperty('value', '1.85')
    expect(lineWidth).toHaveProperty('value', '620')
    expect(layout).toHaveProperty('value', 'paragraph')

    await user.selectOptions(lineHeight, '2.2')
    await user.selectOptions(lineWidth, '280')
    await user.selectOptions(layout, 'verse-per-line')
    await user.click(decrease)
    await user.click(decrease)
    await user.click(decrease)
    await user.click(spacing)
    expect(settings.$state).toMatchObject({
      lineHeight: 2.2, maxLineWidth: 280, verseLayout: 'verse-per-line', textScale: 0.9, extraSpacing: true
    })
    expect(wrapper.get('.step-val').text()).toBe('90%')
    expect(spacing.getAttribute('aria-checked')).toBe('true')

    await user.selectOptions(layout, 'paragraph')
    await user.click(increase)
    await user.click(spacing)
    expect(settings.$state).toMatchObject({ verseLayout: 'paragraph', textScale: 0.95, extraSpacing: false })
  } finally {
    wrapper.unmount()
    deploymentProviders.mockRestore()
  }
})

it('keeps E-ink when the dyslexia-friendly preset is turned on and restores the previous typography when turned off', async () => {
  vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  const pinia = createPinia()
  const settings = useSettings(pinia)
  settings.$patch({ theme: 'eink', readerFont: 'lexend', extraSpacing: false, lineHeight: 1.75 })
  const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
  try {
    const preset = getByRole(wrapper.element, 'switch', { name: 'Dyslexia-friendly' })
    preset.click()
    await flushPromises()
    expect(preset.getAttribute('aria-checked')).toBe('true')
    expect(settings.$state).toMatchObject({ theme: 'eink', readerFont: 'atkinson', extraSpacing: true, lineHeight: 2 })

    preset.click()
    await flushPromises()
    expect(preset.getAttribute('aria-checked')).toBe('false')
    expect(settings.$state).toMatchObject({ theme: 'eink', readerFont: 'lexend', extraSpacing: false, lineHeight: 1.75 })
  } finally {
    wrapper.unmount()
    vi.restoreAllMocks()
  }
})

it('names all Settings switches, including the disabled primary comparison translation', async () => {
  const deploymentProviders = vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  const pinia = createPinia()
  const settings = useSettings(pinia)
  useLibrary(pinia).modules = [
    { ...pathologicalModule, id: 'web', name: 'WEB', abbreviation: 'WEB', installed: true },
    { ...pathologicalModule, id: 'geneva', name: 'enggnv1599eb', abbreviation: '', description: '', installed: true }
  ]
  const wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
  try {
    await flushPromises()
    const names = ['Simple mode', 'Dyslexia-friendly', 'Extra letter and word spacing', 'Footnotes', 'Strong’s numbers',
      'Tap a word for word tools', 'Compare WEB', 'Compare Geneva 1599', 'Follow along', 'Bible in a year', 'Draw on the apocrypha', 'Always cite']
    expect(getAllByRole(document.body, 'switch')).toHaveLength(names.length)
    for (const name of names) expect(getByRole(document.body, 'switch', { name })).toBeDefined()
    const primary = getByRole(document.body, 'switch', { name: 'Compare WEB' }) as HTMLButtonElement
    const other = getByRole(document.body, 'switch', { name: 'Compare Geneva 1599' }) as HTMLButtonElement
    expect(primary.disabled).toBe(true)
    expect(primary.getAttribute('aria-checked')).toBe('true')
    expect(other.disabled).toBe(false)
    expect(other.getAttribute('aria-checked')).toBe('true')
    await userEvent.click(other)
    expect(other.getAttribute('aria-checked')).toBe('false')
    expect(settings.compareModuleNames).toEqual(['WEB'])
    expect(primary.getAttribute('aria-checked')).toBe('true')
  } finally {
    wrapper.unmount()
    deploymentProviders.mockRestore()
  }
})

it.each([
  { name: 'all translations', selection: null, restored: true },
  { name: 'an explicit list including KJV', selection: ['WEB', 'KJV', 'ASV'], restored: true },
  { name: 'an explicit list excluding KJV', selection: ['WEB', 'ASV'], restored: false }
])('restores the Compare choice after hiding KJV with $name', async ({ selection, restored }) => {
  const deploymentProviders = vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  const pinia = createPinia()
  const settings = useSettings(pinia)
  const library = useLibrary(pinia)
  settings.compareModuleNames = selection
  library.modules = ['WEB', 'KJV', 'ASV'].map(name => ({
    ...pathologicalModule, id: name, name, abbreviation: name, installed: true, visible: true
  }))
  library.modules.push(
    { ...pathologicalModule, id: 'missing', name: 'Missing' },
    { ...pathologicalModule, id: 'commentary', name: 'Commentary', kind: 'commentary', installed: true }
  )
  const translation = library.modules.find(module => module.name === 'KJV')!
  const wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
  try {
    await flushPromises()
    const kjvSwitch = { name: 'Compare KJV' }
    expect(getByRole(wrapper.element, 'switch', kjvSwitch).getAttribute('aria-checked')).toBe(String(restored))

    translation.visible = false
    await flushPromises()
    expect(queryByRole(wrapper.element, 'switch', kjvSwitch)).toBeNull()
    const asv = getByRole(wrapper.element, 'switch', { name: 'Compare ASV' })
    expect(asv.getAttribute('aria-checked')).toBe('true')
    await userEvent.click(asv)
    expect(asv.getAttribute('aria-checked')).toBe('false')

    translation.visible = true
    await flushPromises()
    expect(getByRole(wrapper.element, 'switch', kjvSwitch).getAttribute('aria-checked')).toBe(String(restored))
    expect(settings.compareModuleNames).toEqual(restored ? ['WEB', 'KJV'] : ['WEB'])
  } finally {
    wrapper.unmount()
    deploymentProviders.mockRestore()
  }
})

describe('Settings provider controls', () => {
  it('shows members one Preferences tab and saves only personal read-aloud fields', async () => {
    const pinia = authenticatedPinia('member')
    const tts = useTtsProvider(pinia)
    tts.ready = true
    tts.config = {
      order: ['local', 'browser'], local: null, cloud: null, remoteAudioCacheSize: 4,
      localProviderVersion: 'fixture-provider-view',
      enabledProviders: ['browser', 'local'], voices: { approved: ['af_heart', 'af_sky'], default: 'af_heart', selected: null }
    }
    const save = vi.spyOn(tts, 'save').mockResolvedValue()
    vi.spyOn(api, 'semanticIndexStatus').mockRejectedValue(new Error('Offline'))
    const wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    try {
      const tabs = getAllByRole(wrapper.element, 'tab')
      expect(tabs).toHaveLength(1)
      expect(getByRole(wrapper.element, 'tab', { name: 'Preferences', selected: true })).toBe(tabs[0])
      expect(getByRole(wrapper.element, 'tabpanel', { name: 'Preferences' }).textContent).toContain('Just for you')
      for (const id of providerControlIds.filter(id => id.startsWith('stt-') || /^tts-(cloud|local-(?!priority))/.test(id))) {
        expect(wrapper.find(`#${id}`).exists()).toBe(false)
      }
      expect(wrapper.text()).not.toContain('Provision an account')
      expect(api.deploymentProviders).not.toHaveBeenCalled()
      const voice = wrapper.get<HTMLSelectElement>('#tts-preferred-voice')
      expect(voice.findAll('option').map(option => option.text())).toEqual(['Server default (af_heart)', 'af_heart', 'af_sky'])
      await voice.setValue('af_sky')
      await wrapper.get('#tts-local-priority').setValue('2')
      await wrapper.get('#tts-browser-priority').setValue('1')
      getByRole(wrapper.element, 'button', { name: 'Save read-aloud' }).click()
      await flushPromises()
      expect(save).toHaveBeenCalledExactlyOnceWith({
        order: ['browser', 'local'], voice: 'af_sky', remoteAudioCacheSize: 4, localProviderVersion: 'fixture-provider-view'
      })
      const tap = getByRole(wrapper.element, 'switch', { name: 'Tap a word for word tools' })
      expect(tap.getAttribute('aria-checked')).toBe('true')
      tap.click()
      await flushPromises()
      expect(tap.getAttribute('aria-checked')).toBe('false')
    } finally {
      wrapper.unmount()
    }
  })

  it('refreshes an expired local confirmation without replaying a stale cache save', async () => {
    const pinia = authenticatedPinia('member')
    vi.spyOn(useSemanticIndex(pinia), 'load').mockResolvedValue()
    const config: TtsConfig = {
      order: ['local', 'browser'], local: null, cloud: null, remoteAudioCacheSize: 4,
      enabledProviders: ['browser', 'local'], localProviderVersion: 'original-view'
    }
    const refreshed: TtsConfig = { ...config, order: ['browser'], localProviderVersion: 'replacement-view' }
    useTtsProvider(pinia).$patch({ config, ready: true })
    const save = vi.spyOn(api, 'saveTtsConfig')
      .mockRejectedValueOnce(new ApiError(409, {
        code: 'TTS_PROVIDER_CHANGED', error: 'Review the refreshed read-aloud options', config: refreshed
      }))
      .mockResolvedValueOnce({ ...refreshed, order: ['browser', 'local'] })
    const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    try {
      const localPriority = wrapper.get<HTMLSelectElement>('#tts-local-priority')
      const cacheSize = wrapper.get<HTMLInputElement>('#tts-remote-audio-cache-size')
      const button = wrapper.get('button.save-provider')
      await cacheSize.setValue(7)
      await button.trigger('click')
      await flushPromises()
      expect(save).toHaveBeenCalledExactlyOnceWith({
        order: ['local', 'browser'], remoteAudioCacheSize: 7, localProviderVersion: 'original-view'
      })
      expect(wrapper.text()).toContain('Review the refreshed read-aloud options')
      expect(localPriority.element.value).toBe('0')
      expect(cacheSize.element.value).toBe('4')
      await localPriority.setValue('2')
      await button.trigger('click')
      await flushPromises()
      expect(save).toHaveBeenNthCalledWith(2, {
        order: ['browser', 'local'], remoteAudioCacheSize: 4, localProviderVersion: 'replacement-view'
      })
    } finally {
      wrapper.unmount()
    }
  })

  it('labels translation choices with friendly names while keeping IDs as option values', async () => {
    const pinia = createPinia()
    useLibrary(pinia).modules = [{ ...pathologicalModule, name: 'enggnv1599eb', installed: true, abbreviation: '', description: '' }]
    const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    try {
      const option = wrapper.get('[aria-label="Default translation"] option[value="enggnv1599eb"]')
      expect(option.text()).toContain('Geneva 1599')
      expect(wrapper.findAll('.row-title').some((row) => row.text().includes('Geneva 1599'))).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['member', 'admin'] as const)('offers embedding discovery and index controls only to authenticated admins (%s)', async (role) => {
    const pinia = authenticatedPinia(role)
    vi.spyOn(useSemanticIndex(pinia), 'load').mockResolvedValue()
    useUi(pinia).openSemanticSettings()
    const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    try {
      await flushPromises()
      if (role === 'admin') {
        const admin = wrapper.get('#administration-panel')
        expect(admin.isVisible()).toBe(true)
        expect(wrapper.get('#administration-tab').attributes('aria-selected')).toBe('true')
        expect(admin.get('#embedding-provider-model').element.closest('.discovery-controls')?.querySelector('button.action')).not.toBeNull()
        expect(admin.find('.semantic-job-actions').exists()).toBe(true)
        expect(admin.find('.semantic-job-status').exists()).toBe(true)
      } else {
        expect(wrapper.find('#administration-panel').exists()).toBe(false)
        expect(wrapper.find('#embedding-provider-model').exists()).toBe(false)
        expect(wrapper.find('#embedding-provider-api-key').exists()).toBe(false)
        expect(wrapper.find('.semantic-job-actions').exists()).toBe(false)
        expect(wrapper.get('#preferences-panel .semantic-job-status').isVisible()).toBe(true)
      }
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['saved', 'edited', 'unset', 'unavailable'] as const)(
    'initializes the embedding form on a direct load (%s)',
    async (scenario) => {
      const pinia = authenticatedPinia('admin')
      const response = deferred<EmbeddingProviderConfig | null>()
      vi.spyOn(api, 'embeddingProvider').mockReturnValue(response.promise)
      const status = vi.spyOn(api, 'semanticIndexStatus').mockResolvedValue(useSemanticIndex(pinia).status)
      vi.mocked(api.deploymentProviders).mockResolvedValue({
        embeddings: { source: 'external', engine: 'tei', baseUrl: 'http://default/v1', model: 'default-model',
          batchSize: 16, readiness: { state: 'unchecked', checkedAt: null } }
      })
      if (scenario === 'unavailable') status.mockRejectedValue(new Error('Offline'))

      const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
      const input = (name: string) => wrapper.get<HTMLInputElement>(`#embedding-provider-${name}`)
      try {
        await wrapper.get('#administration-tab').trigger('click')
        await flushPromises()
        expect(input('model').element.value).toBe('')
        if (scenario === 'edited') await input('model').setValue('my-edit')
        response.resolve(scenario === 'unset' ? null : {
          kind: 'local', baseUrl: 'http://saved/v1', model: 'saved-model', batchSize: 12, hasApiKey: false
        })
        await flushPromises()
        const expected = {
          saved: ['local', 'http://saved/v1', 'saved-model', '12'],
          edited: ['openai-compatible', 'https://api.openai.com/v1', 'my-edit', '32'],
          unset: ['local', 'http://default/v1', 'default-model', '16'],
          unavailable: ['openai-compatible', 'https://api.openai.com/v1', '', '32']
        }[scenario]
        expect(['kind', 'base-url', 'model', 'batch-size'].map((name) => input(name).element.value)).toEqual(expected)
      } finally {
        wrapper.unmount()
      }
    }
  )

  it('keeps embedding discovery when the deployment default arrives after the saved provider', async () => {
    const pinia = authenticatedPinia('admin')
    const deployment = deferred<Awaited<ReturnType<typeof api.deploymentProviders>>>()
    vi.mocked(api.deploymentProviders).mockReturnValue(deployment.promise)
    vi.spyOn(api, 'embeddingProvider').mockResolvedValue({
      kind: 'local', baseUrl: 'http://saved/v1', model: 'saved-model', batchSize: 12, hasApiKey: false
    })
    vi.spyOn(api, 'semanticIndexStatus').mockResolvedValue(useSemanticIndex(pinia).status)
    const discovery = deferred<ProviderDiscoveryResult>()
    vi.spyOn(api, 'discoverProvider').mockReturnValue(discovery.promise)

    const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    try {
      await wrapper.get('#administration-tab').trigger('click')
      await flushPromises()
      expect(wrapper.get<HTMLInputElement>('#embedding-provider-model').element.value).toBe('saved-model')
      await wrapper.findAll('button').find((button) => button.text() === 'Test & load'
        && button.element.closest('.discovery-controls')?.querySelector('#embedding-provider-model'))!.trigger('click')
      deployment.resolve({
        embeddings: { source: 'external', engine: 'tei', baseUrl: 'http://default/v1', model: 'default-model',
          batchSize: 16, readiness: { state: 'unchecked', checkedAt: null } }
      })
      await flushPromises()
      discovery.resolve(discoveryResult([{ id: 'found', name: 'Found', compatibility: 'confirmed', capabilities: ['embedding'] }], []))
      await flushPromises()
      expect(wrapper.text()).toContain('Loaded 1 model')
    } finally {
      wrapper.unmount()
    }
  })

  it('labels active deployment defaults, scrolls to Semantic search, and permits account overrides and opt-out', async () => {
    const pinia = authenticatedPinia('admin')
    const semantic = useSemanticIndex(pinia)
    vi.spyOn(semantic, 'load').mockResolvedValue()
    const tts = useTtsProvider(pinia)
    const stt = useSttProvider(pinia)
    semantic.provider = { kind: 'local', baseUrl: 'http://embed/v1', model: 'minilm', batchSize: 16, hasApiKey: false, deploymentDefault: true }
    tts.config = { order: ['local', 'browser'], local: { provider: 'openai-compatible', baseUrl: 'http://tts/v1', model: 'kokoro', voice: 'af_heart', hasApiKey: false }, cloud: null, remoteAudioCacheSize: 4, deploymentDefault: true }
    stt.config = { order: ['local', 'browser'], local: { provider: 'openai-compatible', baseUrl: 'http://stt/v1', model: 'whisper', hasApiKey: false }, cloud: null, deploymentDefault: true }
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({
      embeddings: { source: 'external', engine: 'tei', baseUrl: 'http://embed/v1', model: 'minilm', batchSize: 16, readiness: { state: 'unchecked', checkedAt: null } },
      tts: { source: 'bundled', engine: 'kokoro', baseUrl: 'http://tts/v1', model: 'kokoro', voice: 'af_heart', readiness: { state: 'starting', checkedAt: 1 } },
      stt: { source: 'bundled', engine: 'speaches', baseUrl: 'http://stt/v1', model: 'whisper', readiness: { state: 'starting', checkedAt: 1 } }
    })
    const scroll = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
    const ui = useUi(pinia)
    ui.openSemanticSettings()
    const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    try {
      await flushPromises()
      expect(wrapper.findAll('.badge').filter((badge) => badge.text() === 'Deployment default · active')).toHaveLength(3)
      expect(wrapper.get('#embedding-provider-kind').element).toHaveProperty('value', 'local')
      expect(wrapper.get('#embedding-provider-model').element).toHaveProperty('value', 'minilm')
      expect(scroll).toHaveBeenCalledWith({ block: 'start' })
      expect(ui.settingsSection).toBeNull()
      const save = vi.spyOn(semantic, 'save').mockResolvedValue()
      await wrapper.get('#embedding-provider-base-url').setValue('http://account/v1')
      await wrapper.get('#embedding-provider-model').setValue('account-model')
      await wrapper.findAll('button').find((button) => button.text() === 'Save embedding provider')!.trigger('click')
      expect(save).toHaveBeenCalledWith({ kind: 'local', baseUrl: 'http://account/v1', model: 'account-model', batchSize: 16 })
      vi.stubGlobal('confirm', vi.fn(() => true))
      const remove = vi.spyOn(semantic, 'remove').mockResolvedValue()
      await wrapper.findAll('button').find((button) => button.text() === 'Disconnect')!.trigger('click')
      expect(remove).toHaveBeenCalledOnce()
      expect(wrapper.get('#tts-local-priority').element).toHaveProperty('value', '1')
      await wrapper.get('#tts-local-priority').setValue('0')
      await wrapper.get('#tts-browser-priority').setValue('1')
      const saveTts = vi.spyOn(tts, 'save').mockResolvedValue()
      await wrapper.findAll('button').find((button) => button.text() === 'Save read-aloud')!.trigger('click')
      expect(saveTts).toHaveBeenCalledExactlyOnceWith({ order: ['browser'], remoteAudioCacheSize: 4 })
    } finally {
      wrapper.unmount()
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
      vi.unstubAllGlobals()
    }
  })

  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  })

  it('associates every provider field with a visible label', async () => {
    const app = createSSRApp({ render: () => h(SettingsScreen) })
    app.use(authenticatedPinia('admin'))

    const html = await renderToString(app)

    for (const id of providerControlIds) {
      expect(controlTag(html, id)).toContain(`name="${id}"`)
      expect(html).toMatch(new RegExp(`<label[^>]*\\sfor="${id}"`))
    }
  })

  it('marks provider identifiers and secrets as non-login credentials', async () => {
    const app = createSSRApp({ render: () => h(SettingsScreen) })
    app.use(authenticatedPinia('admin'))

    const html = await renderToString(app)

    for (const id of ordinaryAutofillTargets) {
      const tag = controlTag(html, id)
      expect(tag).toContain('autocomplete="off"')
      expect(tag).toContain('data-1p-ignore="true"')
      expect(tag).toContain('data-bwignore="true"')
      expect(tag).toContain('data-lpignore="true"')
    }
    for (const id of secretIds) {
      const tag = controlTag(html, id)
      expect(tag).toContain('type="password"')
      expect(tag).toContain('autocomplete="new-password"')
      expect(html).toContain(`aria-controls="${id}"`)
    }
  })

  it('renders the bounded remote audio buffer control', async () => {
    const app = createSSRApp({ render: () => h(SettingsScreen) })
    app.use(createPinia())

    const html = await renderToString(app)
    const tag = controlTag(html, 'tts-remote-audio-cache-size')

    expect(tag).toContain('type="number"')
    expect(tag).toContain('min="3"')
    expect(tag).toContain('max="8"')
    expect(tag).toContain('step="1"')
    expect(html).toContain('Remote audio buffer')
  })

  it('searches and selects discovered cloud voices while local voices remain manual', async () => {
    const discover = vi.spyOn(api, 'discoverProvider').mockResolvedValue(discoveryResult(
      [discoveredModel('tts-kokoro', 'Kokoro')],
      [
        { id: 'af_sky', name: 'Sky' },
        { id: 'am_adam', name: 'Adam' }
      ]
    ))
    const wrapper = await mountSettings(undefined, 'admin')

    const localVoice = wrapper.get('#tts-local-voice')
    expect(localVoice.element.closest('.provider-field')?.textContent).toContain('Enter a voice ID manually')
    await localVoice.setValue('local-custom')
    await localVoice.trigger('blur')
    expect((localVoice.element as HTMLInputElement).value).toBe('local-custom')
    expect(discover).not.toHaveBeenCalled()

    await wrapper.get('#tts-cloud-discovery').trigger('click')
    await flushPromises()
    const cloudVoice = wrapper.get('#tts-cloud-voice')
    expect(cloudVoice.element.closest('.provider-field')?.textContent).toContain('search provider voices by name or ID')
    await cloudVoice.trigger('focus')
    await cloudVoice.setValue('ADAM')
    const options = wrapper.findAll('[role="option"]')
    expect(options).toHaveLength(1)
    expect(options[0]!.text()).toContain('am_adam')
    await options[0]!.trigger('mousedown')
    expect((cloudVoice.element as HTMLInputElement).value).toBe('am_adam')
  })

  it('keeps the current model and voice when older model-specific discovery finishes last', async () => {
    const modelA = deferred<ProviderDiscoveryResult>()
    const modelB = deferred<ProviderDiscoveryResult>()
    const discover = vi.spyOn(api, 'discoverProvider')
      .mockResolvedValueOnce(discoveryResult([
        discoveredModel('model-a', 'Model A'),
        discoveredModel('model-b', 'Model B')
      ], [{ id: 'voice-initial', name: 'Initial' }]))
      .mockImplementation((input) => {
        if (input.model === 'model-a') return modelA.promise
        if (input.model === 'model-b') return modelB.promise
        throw new Error(`Unexpected model ${input.model}`)
      })
    const wrapper = await mountSettings(undefined, 'admin')

    await wrapper.get('#tts-cloud-discovery').trigger('click')
    await flushPromises()
    await selectOpenOption(wrapper, '#tts-cloud-model', 'Model A')
    await selectOpenOption(wrapper, '#tts-cloud-model', 'Model B')

    modelB.resolve(discoveryResult([
      discoveredModel('model-a', 'Model A'),
      discoveredModel('model-b', 'Model B')
    ], [{ id: 'voice-b', name: 'Voice B' }]))
    await flushPromises()
    expect((wrapper.get('#tts-cloud-model').element as HTMLInputElement).value).toBe('model-b')

    modelA.resolve(discoveryResult([
      discoveredModel('model-a', 'Model A'),
      discoveredModel('model-b', 'Model B')
    ], [{ id: 'voice-a', name: 'Voice A' }]))
    await flushPromises()

    const cloudVoice = wrapper.get('#tts-cloud-voice')
    expect((cloudVoice.element as HTMLInputElement).value).toBe('af_sky')
    await cloudVoice.trigger('focus')
    expect(wrapper.findAll('[role="option"]').map((option) => option.text())).toEqual(['Voice Bvoice-b'])
    expect(cloudVoice.element.closest('.discovery-combobox')?.querySelector('.stale')?.textContent)
      .toContain('will be preserved')
    expect(discover.mock.calls.map(([input]) => input.model)).toEqual(['tts-kokoro', 'model-a', 'model-b'])
  })

  it('keeps an empty discovered voice catalog usable through manual entry', async () => {
    vi.spyOn(api, 'discoverProvider').mockResolvedValue(discoveryResult(
      [discoveredModel('tts-kokoro', 'Kokoro')], []
    ))
    const wrapper = await mountSettings(undefined, 'admin')

    await wrapper.get('#tts-cloud-discovery').trigger('click')
    await flushPromises()
    const cloudVoice = wrapper.get('#tts-cloud-voice')
    expect(cloudVoice.element.closest('.provider-field')?.textContent).toContain('did not report any voices')
    await cloudVoice.setValue('manual-cloud-voice')
    await cloudVoice.trigger('blur')
    expect((cloudVoice.element as HTMLInputElement).value).toBe('manual-cloud-voice')
    expect(cloudVoice.element.closest('.discovery-combobox')?.querySelector('.stale')?.textContent)
      .toContain('will be preserved')
  })
})

const savedLocalVoice: TtsConfig = {
  order: ['local'], remoteAudioCacheSize: 4,
  local: {
    provider: 'openai-compatible', baseUrl: 'http://tts.local/v1',
    model: 'kokoro', voice: 'af_heart', hasApiKey: false
  },
  cloud: null
}

function stubVoiceAudio() {
  const play = vi.fn(async () => undefined)
  const pause = vi.fn()
  const load = vi.fn()
  const removeAttribute = vi.fn()
  const audio = { src: '', play, pause, load, removeAttribute, onended: null as (() => void) | null, onerror: null }
  const Audio = vi.fn(function () { return audio })
  vi.stubGlobal('Audio', Audio)
  const createUrl = vi.spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:voice-test').mockReturnValueOnce('blob:voice-unlock')
  const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  return { audio, Audio, createUrl, revokeUrl }
}

describe('saved read-aloud order for the Settings font comparison', () => {
  const verse = 'Your word is a lamp to my feet, and a light for my path.'
  const speak = vi.fn()
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      constructor(readonly text: string) {}
    })
    speak.mockReset()
    vi.stubGlobal('speechSynthesis', { paused: false, cancel: vi.fn(), getVoices: () => [], speak })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function hearVerse(config: TtsConfig) {
    const pinia = createPinia()
    vi.spyOn(api, 'ttsConfig').mockResolvedValue(config)
    await useTtsProvider(pinia).load()
    wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    await wrapper.get('.hear-verse').trigger('click')
    await flushPromises()
    return wrapper
  }

  it.each(['enabled', 'disabled', 'failed'] as const)('waits for an %s load before playing either Settings preview', async outcome => {
    const pinia = authenticatedPinia('member')
    vi.spyOn(useSemanticIndex(pinia), 'load').mockResolvedValue()
    const pending = deferred<void>()
    vi.spyOn(api, 'ttsConfig').mockImplementation(async () => {
      await pending.promise
      if (outcome === 'failed') throw new Error('Offline')
      return { order: outcome === 'enabled' ? ['browser'] : [], local: null, cloud: null, remoteAudioCacheSize: 4 }
    })
    const speech = vi.spyOn(api, 'ttsSpeech').mockRejectedValue(new Error('Unexpected provider request'))
    const load = useTtsProvider(pinia).load().catch(() => undefined)
    wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    const buttons = ['.hear-verse', '#tts-test-voice'].map(selector => wrapper!.get<HTMLButtonElement>(selector))
    for (const button of buttons) {
      expect(button.element.disabled).toBe(true)
      await button.trigger('click')
    }
    expect(speak).not.toHaveBeenCalled()
    pending.resolve()
    await load
    await flushPromises()
    for (const button of buttons) {
      expect(button.element.disabled).toBe(outcome !== 'enabled')
      await button.trigger('click')
    }
    expect(speak).toHaveBeenCalledTimes(outcome === 'enabled' ? 2 : 0)
    expect(speech).not.toHaveBeenCalled()
  })

  it.each(['local', 'cloud'] as const)('plays the saved %s voice before device speech', async (tier) => {
    const { audio } = stubVoiceAudio()
    const speech = vi.spyOn(api, 'ttsSpeech').mockResolvedValue(new Blob(['audio'], { type: 'audio/mpeg' }))
    await hearVerse({
      ...savedLocalVoice, order: [tier, 'browser'],
      cloud: tier === 'cloud' ? {
        provider: 'venice', baseUrl: 'https://tts.example/v1', model: 'tts-kokoro', voice: 'af_sky', hasApiKey: true
      } : null
    })
    expect(speech).toHaveBeenCalledExactlyOnceWith(tier, verse, expect.any(AbortSignal))
    expect(audio.src).toBe('blob:voice-test')
    expect(audio.play).toHaveBeenCalledTimes(2) // Unlock, then play the verse.
    expect(speak).not.toHaveBeenCalled()
  })

  it('falls back to device speech when the only saved provider fails', async () => {
    stubVoiceAudio()
    const speech = vi.spyOn(api, 'ttsSpeech').mockRejectedValue(new Error('offline'))
    await hearVerse(savedLocalVoice)
    expect(speech).toHaveBeenCalledExactlyOnceWith('local', verse, expect.any(AbortSignal))
    expect(speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: verse }))
  })

  it('uses device speech without contacting a provider when none is configured', async () => {
    stubVoiceAudio()
    const speech = vi.spyOn(api, 'ttsSpeech')
    await hearVerse({ order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4 })
    expect(speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: verse }))
    expect(speech).not.toHaveBeenCalled()
  })

  it('keeps font selection available if the provider and device both fail', async () => {
    stubVoiceAudio()
    vi.spyOn(api, 'ttsSpeech').mockRejectedValue(new Error('offline'))
    speak.mockImplementation(() => { throw new Error('device unavailable') })
    const settings = await hearVerse(savedLocalVoice)
    expect(settings.get('.font-comparison [role="alert"]').text()).toContain('Could not play the sample')
    const font = settings.get('.font-comparison [aria-label="Lexend"]')
    await font.trigger('click')
    expect(font.attributes('aria-pressed')).toBe('true')
  })
})

describe('Settings voice sample', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each(['interrupted', 'canceled'])('restores Test voice after an unexpected browser %s', async (code) => {
    class Utterance {
      onstart: (() => void) | null = null
      onerror: ((event: { error: string }) => void) | null = null
      constructor(readonly text: string) {}
    }
    const utterances: Utterance[] = []
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    vi.stubGlobal('speechSynthesis', {
      paused: false,
      cancel: vi.fn(),
      getVoices: () => [],
      speak(utterance: Utterance) {
        utterances.push(utterance)
        utterance.onstart?.()
      }
    })
    const wrapper = await mountSettings({ order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4 })
    try {
      await wrapper.get('#tts-test-voice').trigger('click')
      expect(utterances).toHaveLength(1)
      utterances[0].onerror?.({ error: code })
      await flushPromises()
      expect(wrapper.text()).toContain('Browser voice failed at verse 1')
      expect(wrapper.get('#tts-test-voice').attributes('disabled')).toBeUndefined()
      await wrapper.get('#tts-test-voice').trigger('click')
      expect(utterances).toHaveLength(2)
      expect(utterances[1].text).toBe(utterances[0].text)
    } finally {
      wrapper.unmount()
    }
  })

  it('unlocks during Test voice, synthesizes a short sample, and retries blocked playback through the recovery button', async () => {
    const { audio, Audio, createUrl, revokeUrl } = stubVoiceAudio()
    const pending = deferred<Blob>()
    const speech = vi.spyOn(api, 'ttsSpeech').mockReturnValue(pending.promise)
    const wrapper = await mountSettings(savedLocalVoice)
    try {
      await wrapper.get('#tts-test-voice').trigger('click')
      expect(Audio).toHaveBeenCalledOnce()
      expect(audio.play).toHaveBeenCalledOnce()
      expect(audio.src).toBe('blob:voice-unlock')
      expect(createUrl).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'audio/wav' }))
      expect(wrapper.text()).toContain('Preparing voice sample…')
      expect(speech).toHaveBeenCalledWith('local', 'In the beginning God created the heaven and the earth.', expect.any(AbortSignal))
      expect(wrapper.find('#tts-test-voice').exists()).toBe(false)

      audio.play.mockRejectedValueOnce(new DOMException('private diagnostic', 'NotAllowedError'))
      pending.resolve(new Blob(['audio'], { type: 'audio/mpeg' }))
      await flushPromises()
      expect(audio.src).toBe('blob:voice-test')
      const recovery = wrapper.findAll('button').find((button) => button.text() === 'Tap to start audio')
      expect(recovery).toBeDefined()
      expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:voice-unlock')
      await recovery!.trigger('click')
      await flushPromises()
      expect(audio.play).toHaveBeenCalledTimes(3)
      expect(Audio).toHaveBeenCalledOnce()
      expect(speech).toHaveBeenCalledOnce()
      expect(wrapper.text()).not.toContain('Tap to start audio')
      expect(wrapper.text()).not.toContain('private diagnostic')
      audio.onended?.()
      await flushPromises()
      expect(wrapper.text()).toContain('Voice sample complete')
      expect(wrapper.get('#tts-test-voice').attributes('disabled')).toBeUndefined()
      expect(revokeUrl.mock.calls).toEqual([['blob:voice-unlock'], ['blob:voice-test']])
    } finally {
      wrapper.unmount()
    }
    expect(audio.removeAttribute).toHaveBeenCalledWith('src')
    expect(audio.load).toHaveBeenCalledOnce()
  })

  it('shows a safe synthesis error and permits retry even when unlocking is denied', async () => {
    const { audio } = stubVoiceAudio()
    audio.play.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'))
    vi.spyOn(api, 'ttsSpeech').mockRejectedValue(new ApiError(502, { error: 'secret API key' }))
    const wrapper = await mountSettings(savedLocalVoice)
    try {
      await wrapper.get('#tts-test-voice').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('Local TTS failed at verse 1: request failed (HTTP 502)')
      expect(wrapper.text()).not.toContain('secret API key')
      expect(wrapper.get('#tts-test-voice').attributes('disabled')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('aborts a slow sample when leaving Settings and never plays its late response', async () => {
    const { audio, createUrl, revokeUrl } = stubVoiceAudio()
    const pending = deferred<Blob>()
    const speech = vi.spyOn(api, 'ttsSpeech').mockReturnValue(pending.promise)
    const wrapper = await mountSettings(savedLocalVoice)
    await wrapper.get('#tts-test-voice').trigger('click')
    const signal = speech.mock.calls[0]![2]!
    wrapper.unmount()
    expect(signal.aborted).toBe(true)
    pending.resolve(new Blob(['late audio']))
    await flushPromises()
    expect(audio.play).toHaveBeenCalledOnce()
    expect(createUrl).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'audio/wav' }))
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:voice-unlock')
  })
})

describe('durable semantic rebuild controls', () => {
  it.each(semanticStatusCases)('shows exact Settings status and accent for $name', async ({ status, text, badge, accented, badgeAccented }) => {
    vi.restoreAllMocks()
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    const pinia = createPinia()
    const semantic = useSemanticIndex(pinia)
    semantic.status = status
    const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    try {
      await flushPromises()
      const line = wrapper.get('.semantic-job-status')
      const label = wrapper.get('#semantic-search .soon')
      expect(line.get('span:first-child').text()).toBe(text)
      expect(line.get('[aria-live="polite"]').text()).toBe(text)
      expect(line.classes().includes('failed')).toBe(accented)
      expect(label.text()).toBe(badge)
      expect(label.classes().includes('failed')).toBe(badgeAccented)
    } finally {
      semantic.reset()
      wrapper.unmount()
      vi.restoreAllMocks()
    }
  })

  it('C3 shows textual status beneath Rebuild, disables it while building and cancels once; C5 throttles live announcements', async () => {
    vi.restoreAllMocks()
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    const pinia = authenticatedPinia('admin')
    const semantic = useSemanticIndex(pinia)
    semantic.provider = { kind: 'local', baseUrl: 'http://localhost:1234/v1', model: 'tiny', batchSize: 32, hasApiKey: false }
    const ready = { ...semantic.status, state: 'ready' as const, chunkCount: 100, modules: ['WEB'], model: 'tiny', updatedAt: 1 }
    const running = (percent: number) => ({ ...ready, state: 'building' as const, job: { planned: 100, processed: percent, percent, restarted: false, retries: 0, startedAt: 2 } })
    semantic.status = ready
    const start = vi.spyOn(api, 'rebuildSemanticIndex').mockResolvedValue(running(41))
    vi.spyOn(api, 'embeddingProvider').mockResolvedValue(semantic.provider)
    const poll = vi.spyOn(api, 'semanticIndexStatus').mockResolvedValueOnce(ready).mockResolvedValue(running(42))
    const cancel = vi.spyOn(api, 'cancelSemanticIndexRebuild').mockResolvedValue({ ...ready, lastError: 'Cancelled. The previous index is still in use.', lastErrorAt: 3 })
    vi.stubGlobal('confirm', vi.fn(() => true))
    const wrapper = mount(SettingsScreen, { global: { plugins: [pinia] } })
    try {
      await flushPromises()
      vi.useFakeTimers()
      const button = (label: string) => wrapper.findAll('button').find((node) => node.text() === label)
      const badge = () => wrapper.get('#semantic-search .soon').text()
      const status = () => wrapper.get('.semantic-job-status')
      const live = () => status().get('[aria-live="polite"]').text()
      expect(badge()).toBe('Ready')
      expect(button('Cancel')).toBeUndefined()
      expect(poll).toHaveBeenCalledOnce()
      poll.mockClear()
      await button('Rebuild')!.trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(start).toHaveBeenCalledOnce()
      expect(badge()).toBe('Building 41%')
      expect(button('Rebuild')!.attributes('disabled')).toBeDefined()
      expect(button('Cancel')!.element.tagName).toBe('BUTTON')
      expect(status().text()).toContain('Building 41%')
      expect(button('Rebuild')!.element.compareDocumentPosition(status().element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      const initial = live()
      expect(initial).toContain('Building')
      await vi.advanceTimersByTimeAsync(2000)
      expect(poll).toHaveBeenCalledOnce()
      expect(badge()).toBe('Building 42%')
      expect(live()).toBe(initial)
      poll.mockResolvedValue(running(43))
      await vi.advanceTimersByTimeAsync(2000)
      expect(badge()).toBe('Building 43%')
      expect(live()).toBe(initial)
      poll.mockResolvedValue(running(50))
      await vi.advanceTimersByTimeAsync(2000)
      expect(live()).toBe('Building 50%')
      await button('Cancel')!.trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(cancel).toHaveBeenCalledOnce()
      expect(button('Cancel')).toBeUndefined()
      expect(live()).toBe('Ready · Cancelled. The previous index is still in use.')
      expect(button('Rebuild')!.attributes('disabled')).toBeUndefined()
      semantic.applyStatus(running(50))
      poll.mockResolvedValue({ ...ready, state: 'error', chunkCount: 0, modules: [], model: null, updatedAt: null, lastError: 'Provider returned 500', lastErrorAt: 4 })
      await vi.advanceTimersByTimeAsync(2000)
      expect(live()).toBe('Error: Provider returned 500')
      semantic.applyStatus(running(50))
      poll.mockResolvedValue(ready)
      await vi.advanceTimersByTimeAsync(2000)
      expect(live()).toBe('Ready')
    } finally {
      semantic.reset()
      wrapper.unmount()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})

describe('Administration storage', () => {
  const voice = { voice: 'af_heart', bytes: 2_000_000 }
  const historical = { voice: null, bytes: 1_000_000 }
  const initial: TtsCacheUsage = {
    enabled: true,
    totalBytes: 3_000_000,
    voices: [voice, historical],
    translations: [
      { module: 'WEB+test', bytes: 3_000_000, reclaimableBytes: 1_000_000, voices: [voice, historical] },
      { module: 'KJV', bytes: 2_000_000, reclaimableBytes: 0, voices: [voice] }
    ]
  }
  const empty: TtsCacheUsage = { enabled: false, totalBytes: 0, voices: [], translations: [] }
  const kjvOnly: TtsCacheUsage = {
    ...initial, totalBytes: voice.bytes, voices: [voice], translations: [
      { ...initial.translations[1], reclaimableBytes: voice.bytes }
    ]
  }
  const url = '/api/tts/cache'
  const fetchCache = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
  let wrapper: VueWrapper

  beforeEach(() => {
    vi.restoreAllMocks()
    fetchCache.mockReset().mockRejectedValue(new Error('Unexpected request'))
    vi.stubGlobal('fetch', fetchCache)
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    vi.spyOn(api, 'users').mockResolvedValue([])
  })

  afterEach(() => {
    wrapper.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mountFor(role: 'admin' | 'member') {
    const pinia = authenticatedPinia(role)
    vi.spyOn(useSemanticIndex(pinia), 'load').mockResolvedValue()
    wrapper = mount(SettingsScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    return pinia
  }

  async function openStorage() {
    await wrapper.get('#administration-tab').trigger('click')
    await flushPromises()
    return getByRole(wrapper.element, 'region', { name: 'Storage' })
  }

  it('keeps Storage and its requests out of signed-in member Settings, including direct Administration links', async () => {
    const pinia = mountFor('member')
    useUi(pinia).openSemanticSettings()
    await flushPromises()
    expect(wrapper.find('#administration-tab').exists()).toBe(false)
    expect(wrapper.find('#storage-heading').exists()).toBe(false)
    expect(fetchCache).not.toHaveBeenCalled()
  })

  it('drops a pending Storage request when the active account loses administrator access', async () => {
    const pending = deferred<Response>()
    fetchCache.mockReturnValueOnce(pending.promise)
    const pinia = mountFor('admin')
    const storage = await openStorage()
    expect(getByRole(storage, 'status').textContent).toContain('Loading storage…')
    expect(getByRole<HTMLButtonElement>(storage, 'button', { name: 'Clear all' }).disabled).toBe(true)

    const auth = useAuth(pinia)
    auth.$patch({ user: { ...auth.user!, role: 'member' } })
    pending.resolve(Response.json(initial))
    await flushPromises()
    expect(wrapper.find('#storage-heading').exists()).toBe(false)
    expect(fetchCache).toHaveBeenCalledOnce()
    expect(fetchCache.mock.calls[0][1].signal?.aborted).toBe(true)
  })

  it.each([true, false, undefined])('keeps Storage usable with lowSpace=%s', async (lowSpace) => {
    fetchCache.mockResolvedValueOnce(Response.json({ ...initial, lowSpace }))
    mountFor('admin')
    const storage = await openStorage()
    const warning = 'The speech cache limit exceeds the available disk space.'
    expect(storage.textContent?.includes(warning)).toBe(lowSpace === true)
    expect(getByRole(storage, 'alert').textContent).toBe('')
    expect(getByRole<HTMLButtonElement>(storage, 'button', { name: 'Clear all' }).disabled).toBe(false)
  })

  it('loads physical and translation usage, confirms with keyboard focus, and applies the translation DELETE readback', async () => {
    const cleared = deferred<Response>()
    fetchCache.mockResolvedValueOnce(Response.json(initial)).mockReturnValueOnce(cleared.promise)
    mountFor('admin')
    expect(fetchCache).not.toHaveBeenCalled()
    const storage = await openStorage()
    expect(fetchCache.mock.calls.map(([path, init]) => [path, init.method ?? 'GET'])).toEqual([[url, 'GET']])
    expect(storage.textContent).toContain('Speech cache · 3 MB total')
    expect(storage.textContent).toContain('WEB+test · 3 MB')
    expect(storage.textContent).toContain('KJV · 2 MB')
    expect(storage.textContent).toContain('af_heart · 2 MB')
    expect(storage.textContent).toContain('Unknown voice · 1 MB')

    const user = userEvent.setup()
    const clearShared = getByRole(storage, 'button', { name: 'Clear KJV audio' })
    await user.click(clearShared)
    const sharedDialog = getByRole(document.body, 'dialog', {
      name: 'Clear audio for KJV?',
      description: 'Frees 0 MB. Audio will be generated again the next time anyone plays it.'
    })
    expect(getByRole(sharedDialog, 'button', { name: 'Clear 0 MB' })).toBeDefined()
    await user.click(getByRole(sharedDialog, 'button', { name: 'Cancel' }))
    expect(document.activeElement).toBe(clearShared)

    const clear = getByRole(storage, 'button', { name: 'Clear WEB+test audio' })
    await user.click(clear)
    const dialog = getByRole(document.body, 'dialog', {
      name: 'Clear audio for WEB+test?',
      description: 'Frees 1 MB. Audio will be generated again the next time anyone plays it.'
    })
    expect(document.activeElement).toBe(getByRole(dialog, 'button', { name: 'Cancel' }))
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(clear)
    expect(fetchCache).toHaveBeenCalledOnce()

    await user.click(clear)
    await user.click(getByRole(getByRole(document.body, 'dialog'), 'button', { name: 'Clear 1 MB' }))
    expect(fetchCache).toHaveBeenNthCalledWith(2, `${url}/WEB%2Btest?confirmedCacheBytes=1000000`, expect.objectContaining({ method: 'DELETE' }))
    const buttons = getAllByRole<HTMLButtonElement>(storage, 'button')
    expect(buttons.every(button => button.disabled)).toBe(true)
    expect(getByRole(storage, 'status').textContent).toContain('Clearing audio…')
    expect(document.activeElement).toBe(getByRole(storage, 'heading', { name: 'Storage' }))

    cleared.resolve(Response.json({
      ...initial, totalBytes: 2_000_000, voices: [voice],
      translations: [{ ...initial.translations[1], reclaimableBytes: 2_000_000 }]
    }))
    await flushPromises()
    expect(storage.textContent).toContain('Speech cache · 2 MB total')
    expect(storage.textContent).toContain('KJV · 2 MB')
    expect(queryByRole(storage, 'button', { name: 'Clear WEB+test audio' })).toBeNull()
    expect(getByRole(storage, 'status').textContent).toContain('WEB+test audio cleared.')
  })

  it('asks again when playback increases the bytes a translation clear would free', async () => {
    const updated = { ...initial, translations: [
      initial.translations[0], { ...initial.translations[1], reclaimableBytes: 2_000_000 }
    ] }
    fetchCache.mockResolvedValueOnce(Response.json(initial))
      .mockResolvedValueOnce(Response.json({
        code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: 2_000_000, usage: updated
      }, { status: 409 }))
      .mockResolvedValueOnce(Response.json(empty))
    mountFor('admin')
    const storage = await openStorage()
    const user = userEvent.setup()
    await user.click(getByRole(storage, 'button', { name: 'Clear KJV audio' }))
    await user.click(getByRole(getByRole(document.body, 'dialog'), 'button', { name: 'Clear 0 MB' }))
    await flushPromises()
    expect(fetchCache).toHaveBeenCalledTimes(2)
    const confirmation = getByRole(document.body, 'dialog', {
      name: 'Clear audio for KJV?',
      description: 'Frees 2 MB. Audio will be generated again the next time anyone plays it.'
    })
    expect(document.activeElement).toBe(getByRole(confirmation, 'button', { name: 'Cancel' }))
    await user.click(getByRole(confirmation, 'button', { name: 'Clear 2 MB' }))
    await flushPromises()
    expect(fetchCache).toHaveBeenNthCalledWith(2, `${url}/KJV?confirmedCacheBytes=0`, expect.objectContaining({ method: 'DELETE' }))
    expect(fetchCache).toHaveBeenNthCalledWith(3, `${url}/KJV?confirmedCacheBytes=2000000`, expect.objectContaining({ method: 'DELETE' }))
  })

  it.each([
    { bytes: 500_000, size: '0.5 MB', impact: 'Audio will be generated again the next time anyone plays it.' },
    { bytes: 0, size: '0 MB', impact: 'Audio will be generated again the next time anyone plays it.' }
  ])('asks again when a translation clear would free $size', async ({ bytes, size, impact }) => {
    const voices = bytes ? [voice, { ...historical, bytes }] : [voice]
    const updated = {
      ...initial, totalBytes: voice.bytes + bytes, voices, translations: [
        { ...initial.translations[0], bytes: voice.bytes + bytes, voices, reclaimableBytes: bytes }, initial.translations[1]
      ]
    }
    fetchCache.mockResolvedValueOnce(Response.json(initial))
      .mockResolvedValueOnce(Response.json({
        code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: bytes, usage: updated
      }, { status: 409 }))
      .mockResolvedValueOnce(Response.json(kjvOnly))
    mountFor('admin')
    const storage = await openStorage()
    const user = userEvent.setup()
    await user.click(getByRole(storage, 'button', { name: 'Clear WEB+test audio' }))
    await user.click(getByRole(getByRole(document.body, 'dialog'), 'button', { name: 'Clear 1 MB' }))
    await flushPromises()
    expect(fetchCache).toHaveBeenCalledTimes(2)
    const updatedDialog = getByRole(document.body, 'dialog', {
      name: 'Clear audio for WEB+test?', description: `Frees ${size}. ${impact}`
    })
    await user.click(getByRole(updatedDialog, 'button', { name: `Clear ${size}` }))
    await flushPromises()
    expect(fetchCache).toHaveBeenNthCalledWith(2, `${url}/WEB%2Btest?confirmedCacheBytes=1000000`, expect.objectContaining({ method: 'DELETE' }))
    expect(fetchCache).toHaveBeenNthCalledWith(3, `${url}/WEB%2Btest?confirmedCacheBytes=${bytes}`, expect.objectContaining({ method: 'DELETE' }))
    expect(queryByRole(document.body, 'dialog')).toBeNull()
    expect(getByRole(storage, 'status').textContent).toContain('WEB+test audio cleared.')
    expect(getByRole(storage, 'button', { name: 'Clear KJV audio' })).toBeDefined()
  })

  it('re-prompts clear all with the smaller total and current translation count', async () => {
    fetchCache.mockResolvedValueOnce(Response.json(initial))
      .mockResolvedValueOnce(Response.json({
        code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: voice.bytes, usage: kjvOnly
      }, { status: 409 }))
      .mockResolvedValueOnce(Response.json(empty))
    mountFor('admin')
    const storage = await openStorage()
    const user = userEvent.setup()
    await user.click(getByRole(storage, 'button', { name: 'Clear all' }))
    await user.click(getByRole(getByRole(document.body, 'dialog'), 'button', { name: 'Clear all' }))
    await flushPromises()
    expect(fetchCache).toHaveBeenCalledTimes(2)
    const updated = getByRole(document.body, 'dialog', {
      name: 'Clear all audio cache?',
      description: 'Frees 2 MB across 1 translations for everyone on this server. Audio will be generated again the next time anyone plays it.'
    })
    await user.click(getByRole(updated, 'button', { name: 'Clear all' }))
    await flushPromises()
    expect(fetchCache).toHaveBeenNthCalledWith(2, `${url}?confirmedCacheBytes=3000000`, expect.objectContaining({ method: 'DELETE' }))
    expect(fetchCache).toHaveBeenNthCalledWith(3, `${url}?confirmedCacheBytes=2000000`, expect.objectContaining({ method: 'DELETE' }))
    expect(queryByRole(document.body, 'dialog')).toBeNull()
    expect(storage.textContent).toContain('No cached audio.')
  })

  it.each([
    { opener: 'Clear all', action: 'Clear all', usage: empty, status: 'No cached audio remains.' },
    { opener: 'Clear WEB+test audio', action: 'Clear 1 MB', usage: kjvOnly, status: 'No cached audio remains for WEB+test.' }
  ])('refreshes Storage when the target of $opener is already empty', async ({ opener, action, usage, status }) => {
    fetchCache.mockResolvedValueOnce(Response.json(initial))
      .mockResolvedValueOnce(Response.json({
        code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: 0, usage
      }, { status: 409 }))
    mountFor('admin')
    const storage = await openStorage()
    const user = userEvent.setup()
    await user.click(getByRole(storage, 'button', { name: opener }))
    await user.click(getByRole(getByRole(document.body, 'dialog'), 'button', { name: action }))
    await flushPromises()
    expect(queryByRole(document.body, 'dialog')).toBeNull()
    expect(fetchCache).toHaveBeenCalledTimes(2)
    expect(getByRole(storage, 'status').textContent?.trim()).toBe(status)
    expect(document.activeElement).toBe(getByRole(storage, 'heading', { name: 'Storage' }))
    expect(queryByRole(storage, 'button', { name: 'Clear WEB+test audio' })).toBeNull()
    expect(getByRole<HTMLButtonElement>(storage, 'button', { name: 'Clear all' }).disabled).toBe(usage.totalBytes === 0)
  })

  it('clears with playback caching off and keeps partial-failure readback actionable', async () => {
    const remaining = { ...empty, totalBytes: 5000, voices: [{ ...historical, bytes: 5000 }] }
    fetchCache.mockResolvedValueOnce(Response.json({ ...initial, enabled: false }))
      .mockResolvedValueOnce(Response.json({ error: 'Could not clear speech cache', usage: remaining }, { status: 500 }))
      .mockResolvedValueOnce(Response.json(empty))
    mountFor('admin')
    const storage = await openStorage()
    const user = userEvent.setup()
    const clearAll = getByRole<HTMLButtonElement>(storage, 'button', { name: 'Clear all' })
    expect(storage.textContent).toContain('Playback caching is off.')
    expect(clearAll.disabled).toBe(false)

    const descriptions = [
      'Frees 3 MB across 2 translations for everyone on this server.',
      'Frees <0.01 MB across 0 translations for everyone on this server.'
    ]
    for (const [attempt, description] of descriptions.entries()) {
      await user.click(clearAll)
      const dialog = getByRole(document.body, 'dialog', {
        name: 'Clear all audio cache?',
        description: `${description} Audio will be generated again the next time anyone plays it.`
      })
      await user.click(getByRole(dialog, 'button', { name: 'Clear all' }))
      await flushPromises()
      if (attempt === 0) {
        expect(getByRole(storage, 'alert').textContent).toContain('Could not clear speech cache')
        expect(getByRole(storage, 'status').textContent).toBe('')
        expect(storage.textContent).toContain('Speech cache · <0.01 MB total')
        expect(storage.textContent).toContain('Unknown voice · <0.01 MB')
        expect(getAllByRole(storage, 'button')).toEqual([clearAll])
        expect(clearAll.disabled).toBe(false)
      }
    }
    expect(fetchCache.mock.calls.map(([path, init]) => [path, init.method ?? 'GET'])).toEqual([
      [url, 'GET'], [`${url}?confirmedCacheBytes=3000000`, 'DELETE'], [`${url}?confirmedCacheBytes=5000`, 'DELETE']
    ])
    expect(getByRole(storage, 'alert').textContent).toBe('')
    expect(storage.textContent).toContain('No cached audio.')
    expect(clearAll.disabled).toBe(true)
  })

  it.each([
    {
      status: 500, body: { error: 'Speech cache cleared, but its size could not be read', usage: null },
      message: 'Speech cache cleared, but its size could not be read'
    },
    {
      status: 409, body: { code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: null, usage: null },
      message: 'Could not read speech cache size.'
    }
  ])('drops stale sizes after a $status without usage and can retry the storage read', async ({ status, body, message }) => {
    fetchCache.mockResolvedValueOnce(Response.json(initial))
      .mockResolvedValueOnce(Response.json(body, { status }))
      .mockResolvedValueOnce(Response.json({ error: 'Could not read speech cache size' }, { status: 500 }))
      .mockResolvedValueOnce(Response.json(empty))
    mountFor('admin')
    const storage = await openStorage()
    const user = userEvent.setup()
    await user.click(getByRole(storage, 'button', { name: 'Clear all' }))
    await user.click(getByRole(getByRole(document.body, 'dialog'), 'button', { name: 'Clear all' }))
    await flushPromises()

    expect(getByRole(storage, 'alert').textContent).toContain(message)
    expect(queryByRole(document.body, 'dialog')).toBeNull()
    expect(storage.textContent).not.toContain('MB')
    expect(storage.textContent).not.toContain('No cached audio.')
    expect(queryByRole(storage, 'button', { name: 'Clear all' })).toBeNull()
    await user.click(getByRole(storage, 'button', { name: 'Retry reading storage usage' }))
    await flushPromises()
    expect(fetchCache.mock.calls.map(([path, init]) => [path, init.method ?? 'GET'])).toEqual([
      [url, 'GET'], [`${url}?confirmedCacheBytes=3000000`, 'DELETE'], [url, 'GET'], [url, 'GET']
    ])
    expect(storage.textContent).toContain('No cached audio.')
  })
})
