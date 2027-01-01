// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import userEvent from '@testing-library/user-event'
import { computed, nextTick, ref } from 'vue'
import { getByLabelText, getByRole, queryByRole, within } from '@testing-library/dom'
import App from './App.vue'
import ReadScreen from './screens/ReadScreen.vue'
import readScreenSource from './screens/ReadScreen.vue?raw'
import firstSignInLayoutSource from './components/FirstSignInLayout.vue?raw'
import { api, ApiError, type ChapterPayload, type GeneralBookEntry, type Highlight, type ModuleInfo, type Note } from './services/api'
import { readingPlanDb } from './services/db'
import { readNoteDrafts } from './services/noteDrafts'
import * as db from './services/db'
import { useAuth } from './stores/auth'
import { useNotes } from './stores/notes'
import { useSettings } from './stores/settings'
import { useTtsProvider } from './stores/ttsProvider'
import { pathologicalModule } from './test/fixtures/moduleInfo'
import { createAppRouter } from './router'
import { createMemoryHistory, createWebHashHistory, type Router, type RouterHistory } from 'vue-router'
import { useReader } from './stores/reader'
import { useLibrary } from './stores/library'
import SearchScreen from './screens/SearchScreen.vue'
import { useChatConversations } from './stores/chatConversations'
import { useReadingPlan } from './stores/readingPlan'
import { useAiProvider } from './stores/aiProvider'
import { READER_FONT_SAMPLE } from './readerFonts'
import * as scheduledReading from './composables/useScheduledReading'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const user = {
  id: 'reader', username: 'Reader', role: 'member' as const, mustChangePassword: false, setupCompleted: true
}
const optionalLoads = [
  ['Notes', () => vi.mocked(api.notes)],
  ['Highlights', () => vi.mocked(api.highlights)],
  ['Reading plan', () => vi.mocked(readingPlanDb.get)],
  ['Study partner', () => vi.mocked(api.aiProvider)],
  ['Meaning search', () => vi.mocked(api.embeddingProvider)],
  ['Meaning search', () => vi.mocked(api.semanticIndexStatus)],
  ['Read aloud', () => vi.mocked(api.ttsConfig)],
  ['Voice input', () => vi.mocked(api.sttConfig)],
  ['Chat history', () => vi.mocked(api.chatConversations)]
] as const

let wrapper: VueWrapper | undefined
let pinia: ReturnType<typeof createPinia>
let router: Router

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  pinia = createPinia()
  setActivePinia(pinia)
  useNotes().resetPersonalData()
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network request'))
  vi.spyOn(api, 'authStatus').mockResolvedValue({ state: 'authenticated', user })
  vi.spyOn(api, 'catalog').mockResolvedValue({
    modules: [{ ...pathologicalModule, id: 'WEB', name: 'WEB', installed: true }],
    diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 }
  })
  vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
  vi.spyOn(api, 'readingCursor').mockResolvedValue(null)
  vi.spyOn(api, 'preferences').mockResolvedValue(null)
  vi.spyOn(api, 'saveReadingCursor').mockImplementation(async (value) => value)
  vi.spyOn(api, 'books').mockResolvedValue([{ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 }])
  vi.spyOn(api, 'chapter').mockResolvedValue({ module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1, verses: [] })
  vi.spyOn(api, 'notes').mockResolvedValue([])
  vi.spyOn(api, 'highlights').mockResolvedValue([])
  vi.spyOn(readingPlanDb, 'get').mockResolvedValue(undefined)
  vi.spyOn(api, 'aiProvider').mockResolvedValue({ available: false })
  vi.spyOn(api, 'embeddingProvider').mockResolvedValue(null)
  vi.spyOn(api, 'semanticIndexStatus').mockResolvedValue({
    state: 'unconfigured', chunkCount: 0, modules: [], model: null, updatedAt: null, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null
  })
  vi.spyOn(api, 'ttsConfig').mockResolvedValue({ order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4 })
  vi.spyOn(api, 'sttConfig').mockResolvedValue({ order: ['browser'], local: null, cloud: null })
  vi.spyOn(api, 'chatConversations').mockResolvedValue([])
})

afterEach(() => {
  wrapper?.unmount()
  delete document.documentElement.dataset.motion
  document.body.innerHTML = ''
  wrapper = undefined
  vi.unstubAllGlobals()
  useNotes().resetPersonalData()
  useReader().activateUser(null)
  useSettings().activateUser(null)
  router?.options.history.destroy()
})

async function startApp(path = '/read', history: RouterHistory = createMemoryHistory()) {
  router = createAppRouter(history)
  await router.push(path)
  wrapper = mount(App, { global: { plugins: [pinia, router] } })
  await flushPromises()
  return wrapper
}

function passage(chapter: number, module = 'WEB'): ChapterPayload {
  return {
    module, book: 'Gen', bookName: 'Genesis', chapter,
    verses: [1, 2, 3].map((n) => ({ n, text: '', notes: [], segments: [], crossReferences: [] }))
  }
}

async function navigate(app: VueWrapper, label: string) {
  await app.findAll('.rail-btn').find((button) => button.text() === label)!.trigger('click')
  await flushPromises()
}

describe('Reduce motion', () => {
  function mockReducedMotionDevice() {
    const media = Object.assign(new EventTarget(), {
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn()
    })
    vi.spyOn(window, 'matchMedia').mockReturnValue(media)
    return media
  }

  it('follows live device changes and labels the static app loader', async () => {
    const status = deferred<Awaited<ReturnType<typeof api.authStatus>>>()
    vi.mocked(api.authStatus).mockReturnValueOnce(status.promise)
    const media = mockReducedMotionDevice()
    const app = await startApp()
    const root = document.documentElement

    expect(window.matchMedia).toHaveBeenCalledWith(media.media)
    expect(root.dataset.motion).toBe('reduce')
    expect(app.get('.loading-page [role="status"]').text()).toBe('Loading…')
    expect(app.get('.loading-mark').classes()).toContain('static')

    media.matches = false
    media.dispatchEvent(new Event('change'))
    await flushPromises()
    expect(root.hasAttribute('data-motion')).toBe(false)
    expect(app.find('.loading-page [role="status"]').exists()).toBe(false)
    expect(app.get('.loading-mark').classes()).not.toContain('static')

    status.resolve({ state: 'authenticated', user })
    await flushPromises()
  })

  it('persists choices per member and lets an explicit choice override the device', async () => {
    mockReducedMotionDevice()
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [], highlights: [] })
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    const app = await startApp('/settings')
    document.body.append(app.element)
    const root = document.documentElement
    const option = (name: string) => within(getByRole(app.element, 'radiogroup', { name: 'Reduce motion' }))
      .getByRole('radio', { name })

    expect(option('Follow device').getAttribute('aria-checked')).toBe('true')
    expect(root.dataset.motion).toBe('reduce')
    option('Always off').click()
    await flushPromises()
    expect(option('Always off').getAttribute('aria-checked')).toBe('true')
    expect(root.dataset.motion).toBe('full')

    useAuth().user = { ...user, id: 'different-reader' }
    await flushPromises()
    expect(option('Follow device').getAttribute('aria-checked')).toBe('true')
    expect(root.dataset.motion).toBe('reduce')
    option('Always on').click()
    await flushPromises()
    expect(option('Always on').getAttribute('aria-checked')).toBe('true')

    useAuth().user = user
    await flushPromises()
    expect(option('Always off').getAttribute('aria-checked')).toBe('true')
    expect(root.dataset.motion).toBe('full')
    useAuth().user = { ...user, id: 'different-reader' }
    await flushPromises()
    expect(option('Always on').getAttribute('aria-checked')).toBe('true')
    expect(root.dataset.motion).toBe('reduce')
  })
})

async function signIn(app: VueWrapper, password = 'example-password') {
  const form = app.get('form.auth-card')
  await form.get('[autocomplete="username"]').setValue(user.username)
  await form.get('[autocomplete="current-password"]').setValue(password)
  await form.trigger('submit')
  await flushPromises()
}

describe('first sign-in', () => {
  const forced = { ...user, mustChangePassword: true, setupCompleted: false }
  const voiceURI = 'device:English Voice'
  const headings = [
    'Which Bible translation?', 'Text size and font', 'Which read-aloud voice?'
  ]

  beforeEach(() => {
    const modules = ['WEB', 'KJV'].map((name) => ({
      ...pathologicalModule, id: name, name, abbreviation: name, description: name, language: 'en', installed: true
    }))
    vi.mocked(api.catalog).mockResolvedValue({
      modules, diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 }
    })
    vi.mocked(api.chapter).mockImplementation(async (module, book, chapter) => ({
      ...passage(chapter, module), book
    }))
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => [{ voiceURI, name: 'English Voice', lang: 'en-US', default: false, localService: true }],
      cancel: vi.fn()
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function control<T extends HTMLInputElement | HTMLSelectElement>(app: VueWrapper, label: string | RegExp) {
    return new DOMWrapper(getByLabelText<T>(app.element as HTMLElement, label, { exact: false }))
  }

  async function clickButton(app: VueWrapper, name: string) {
    const button = getByRole<HTMLButtonElement>(app.element as HTMLElement, 'button', { name })
    expect(button.disabled).toBe(false)
    button.focus()
    button.click()
    await flushPromises()
  }

  function expectStep(app: VueWrapper, step: 1 | 2 | 3, focused = false) {
    const region = app.element as HTMLElement
    const heading = getByRole(region, 'heading', { level: 1, name: headings[step - 1] })
    expect(app.get(`#${heading.getAttribute('aria-describedby')}`).text()).toBe(`Step ${step} of 3`)
    if (focused) expect(document.activeElement).toBe(heading)
    expect(queryByRole(region, 'navigation')).toBeNull()
  }

  it('blocks navigation until the temporary password changes, saves setup choices, and returns to Read', async () => {
    vi.mocked(api.authStatus).mockResolvedValue({ state: 'anonymous' })
    const login = vi.spyOn(api, 'login').mockResolvedValueOnce(forced).mockResolvedValueOnce(user)
    const changePassword = vi.spyOn(api, 'changePassword')
      .mockRejectedValueOnce(new ApiError(403, { error: 'Current password is incorrect' }))
      .mockResolvedValueOnce(undefined)
    const completeSetup = vi.spyOn(api, 'completeSetup').mockResolvedValue(undefined)
    const savePreferences = vi.spyOn(api, 'savePreferences').mockRejectedValueOnce(new Error('Offline'))
      .mockImplementation(async (value) => {
        vi.mocked(api.preferences).mockResolvedValue(value)
        return value
      })
    vi.spyOn(api, 'logout').mockResolvedValue(undefined)
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [], highlights: [] })
    const app = await startApp('/search')
    const region = document.createElement('div')
    document.body.append(region)
    region.append(app.element)
    const style = document.createElement('style')
    // Vitest stubs SFC CSS. Apply the layout's deep rules as descendant selectors in this fixture.
    const source = new DOMParser().parseFromString(firstSignInLayoutSource, 'text/html')
    style.textContent = source.querySelector('style[scoped]')!.textContent!.replace(/:deep\((.*)\)/g, '$1')
    document.head.append(style)
    try {
      await signIn(app, 'temporary reader password')
      expect(login).toHaveBeenCalledWith(user.username, 'temporary reader password')
      const passwordHeading = getByRole(region, 'heading', { name: 'Choose a new password' })
      expect(document.activeElement).toBe(passwordHeading)
      expect(queryByRole(region, 'navigation')).toBeNull()
      expect(app.find('a[href]').exists()).toBe(false)
      expect(queryByRole(region, 'heading', { name: headings[0] })).toBeNull()
      expect(api.catalog).not.toHaveBeenCalled()
      expect(api.preferences).not.toHaveBeenCalled()
      expect(api.notes).not.toHaveBeenCalled()
      await router.push('/settings')
      await flushPromises()
      expect(getByRole(region, 'heading', { name: 'Choose a new password' })).toBe(passwordHeading)
      expect(queryByRole(region, 'navigation')).toBeNull()
      const saveButton = getByRole(region, 'button', { name: 'Save new password' })
      expect(getComputedStyle(saveButton).minHeight).toBe('44px')
      expect(getComputedStyle(saveButton).minWidth).toBe('44px')

      await clickButton(app, 'Save new password')
      expect(getByRole(region, 'alert').textContent).toContain('Enter your temporary password')
      const temporary = control<HTMLInputElement>(app, 'Temporary password')
      const nextPassword = control<HTMLInputElement>(app, /^New password/)
      const confirm = control<HTMLInputElement>(app, 'Confirm new password')
      expect(temporary.attributes('autocomplete')).toBe('current-password')
      expect(nextPassword.attributes('autocomplete')).toBe('new-password')
      await temporary.setValue('temporary reader password')
      await nextPassword.setValue('short')
      await clickButton(app, 'Save new password')
      expect(getByRole(region, 'alert').textContent).toContain('Use between 12 and 256 characters')
      await nextPassword.setValue('permanent reader password')
      await confirm.setValue('mismatched reader password')
      await clickButton(app, 'Save new password')
      expect(getByRole(region, 'alert').textContent).toContain('The new passwords do not match')
      expect(changePassword).not.toHaveBeenCalled()
      await confirm.setValue('permanent reader password')
      await clickButton(app, 'Save new password')
      expect(getByRole(region, 'alert').textContent).toContain('Current password is incorrect')
      expect(queryByRole(region, 'heading', { name: headings[0] })).toBeNull()
      await clickButton(app, 'Save new password')
      expect(changePassword).toHaveBeenCalledTimes(2)
      expect(changePassword).toHaveBeenLastCalledWith('temporary reader password', 'permanent reader password')

      expectStep(app, 1, true)
      for (const name of ['Next', 'Skip']) {
        const button = getByRole(region, 'button', { name })
        expect(getComputedStyle(button).minHeight).toBe('44px')
        expect(getComputedStyle(button).minWidth).toBe('44px')
      }
      await control<HTMLSelectElement>(app, 'Bible translation').setValue('KJV')
      await clickButton(app, 'Next')
      expectStep(app, 2, true)
      const sample = app.get<HTMLElement>('[aria-pressed="true"] ~ .font-sample')
      expect(sample.text()).toContain('Your word is a lamp to my feet')
      expect(sample.element.style.fontSize).toBe('20px')
      const textSize = control<HTMLInputElement>(app, 'Text size')
      expect(textSize.attributes('aria-valuetext')).toBe('100%')
      await textSize.setValue('1.3')
      await control<HTMLInputElement>(app, 'Extra spacing between letters and words').setValue(true)
      expect(textSize.attributes('aria-valuetext')).toBe('130%')
      expect(sample.element.style.fontSize).toBe('26px')
      expect(sample.element.style.letterSpacing).toBe('0.03em')
      expect(sample.element.style.wordSpacing).toBe('0.12em')
      await clickButton(app, 'Atkinson Hyperlegible')
      expect(getByRole(region, 'button', { name: 'Atkinson Hyperlegible' }).getAttribute('aria-pressed')).toBe('true')
      expect(app.get<HTMLElement>('[aria-pressed="true"] ~ .font-sample').element.style.fontFamily).toContain('Atkinson Hyperlegible')

      await clickButton(app, 'Back')
      expectStep(app, 1, true)
      expect(control<HTMLSelectElement>(app, 'Bible translation').element.value).toBe('KJV')
      await clickButton(app, 'Next')
      expectStep(app, 2, true)
      expect(control<HTMLInputElement>(app, 'Extra spacing between letters and words').element.checked).toBe(true)
      expect(control<HTMLInputElement>(app, 'Text size').element.value).toBe('1.3')
      expect(getByRole(region, 'button', { name: 'Atkinson Hyperlegible' }).getAttribute('aria-pressed')).toBe('true')
      const displayNext = getByRole<HTMLButtonElement>(region, 'button', { name: 'Next' })
      expect(displayNext.disabled).toBe(false)
      displayNext.focus()
      // Happy DOM applies raw floating-point modulo to decimal range steps.
      await app.get('form').trigger('submit')
      await flushPromises()
      expectStep(app, 3, true)
      await control<HTMLSelectElement>(app, 'Read-aloud voice').setValue(voiceURI)
      expect(savePreferences).not.toHaveBeenCalled()
      expect(completeSetup).not.toHaveBeenCalled()

      await clickButton(app, 'Finish and read')
      expect(getByRole(region, 'alert').textContent).toContain('Could not finish setup')
      expect(completeSetup).not.toHaveBeenCalled()
      expectStep(app, 3)
      await clickButton(app, 'Finish and read')
      const choices = { defaultModuleName: 'KJV', textScale: 1.3, extraSpacing: true, readerFont: 'atkinson', browserVoiceURI: voiceURI }
      expect(savePreferences).toHaveBeenCalledTimes(2)
      expect(savePreferences).toHaveBeenLastCalledWith({ preferences: choices, updated_at: expect.any(Number) })
      expect(completeSetup).toHaveBeenCalledTimes(1)
      expect(useSettings().$state).toMatchObject(choices)
      expect(document.documentElement.style.getPropertyValue('--font-ui')).toContain('Atkinson Hyperlegible')
      expect(router.currentRoute.value.name).toBe('read')
      expect(app.findComponent(ReadScreen).exists()).toBe(true)
      const nav = getByRole(region, 'navigation', { name: 'Main navigation' })
      expect(getByRole(nav.querySelector<HTMLElement>('.rail-items')!, 'button', { name: 'Read' }).getAttribute('aria-current')).toBe('page')

      await navigate(app, 'Settings')
      await clickButton(app, 'Sign out')
      expect(document.documentElement.style.getPropertyValue('--font-ui')).toBe('')
      await signIn(app, 'permanent reader password')
      expect(login).toHaveBeenCalledTimes(2)
      expect(login).toHaveBeenLastCalledWith(user.username, 'permanent reader password')
      expect(app.find('.first-sign-in').exists()).toBe(false)
      expect(app.findComponent(ReadScreen).exists()).toBe(true)
      expect(useSettings().$state).toMatchObject(choices)
      expect(completeSetup).toHaveBeenCalledTimes(1)
    } finally {
      style.remove()
    }
  })

  it.each([null, voiceURI])('compares the same verse in setup and hears it with saved voice %s or the browser default', async (savedVoice) => {
    vi.mocked(api.authStatus).mockResolvedValue({
      state: 'authenticated', user: { ...forced, mustChangePassword: false }
    })
    if (savedVoice) vi.mocked(api.preferences).mockResolvedValue({ preferences: { browserVoiceURI: savedVoice }, updated_at: 1 })
    const savePreferences = vi.spyOn(api, 'savePreferences').mockImplementation(async (value) => value)
    const completeSetup = vi.spyOn(api, 'completeSetup').mockResolvedValue(undefined)
    class Utterance {
      voice: SpeechSynthesisVoice | null = null
      constructor(readonly text: string) {}
    }
    const utterances: Utterance[] = []
    const cancel = vi.fn()
    const selectedVoice = { voiceURI, name: 'English Voice', lang: 'en-US', default: false, localService: true }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    vi.stubGlobal('speechSynthesis', {
      paused: false, getVoices: () => [selectedVoice], cancel,
      speak: (utterance: Utterance) => utterances.push(utterance)
    })
    const app = await startApp('/settings')
    const speech = vi.spyOn(api, 'ttsSpeech')
    vi.mocked(api.ttsConfig).mockResolvedValue({
      order: ['local', 'browser'], remoteAudioCacheSize: 4, cloud: null,
      local: { provider: 'openai-compatible', baseUrl: 'http://tts.example/v1', model: 'kokoro', voice: 'af_heart', hasApiKey: false }
    })
    await useTtsProvider().load()
    document.body.append(app.element)
    await clickButton(app, 'Next')
    expectStep(app, 2)
    const group = getByRole(app.element as HTMLElement, 'group', { name: 'Reader font' })
    const verse = 'Your word is a lamp to my feet, and a light for my path.'
    expect([...group.querySelectorAll('.font-sample')].map(el => el.textContent?.trim())).toEqual(Array(4).fill(verse))
    await clickButton(app, 'Hear this verse')
    expect(utterances[0]?.text).toBe(verse)
    expect(utterances[0]?.voice).toEqual(savedVoice ? selectedVoice : null)
    expectStep(app, 2)
    await clickButton(app, 'OpenDyslexic')
    const card = getByRole(group, 'button', { name: 'OpenDyslexic' })
    expect(card.getAttribute('aria-pressed')).toBe('true')
    expect(card.parentElement?.textContent).toContain('Selected')
    expect(card.parentElement?.querySelector<HTMLElement>('.font-sample')?.style.fontFamily).toContain('OpenDyslexic')
    const cancelsBeforeNext = cancel.mock.calls.length
    // As in the setup flow above, Happy DOM misvalidates decimal range steps.
    await app.get('form').trigger('submit')
    await flushPromises()
    expectStep(app, 3)
    expect(cancel.mock.calls.length).toBeGreaterThan(cancelsBeforeNext)
    await control<HTMLSelectElement>(app, 'Read-aloud voice').setValue(voiceURI)
    await clickButton(app, 'Back')
    expectStep(app, 2)
    await clickButton(app, 'Hear this verse')
    expect(utterances[1]?.text).toBe(verse)
    expect(speech).not.toHaveBeenCalled()
    expect(utterances[1]?.voice).toEqual(selectedVoice)
    expect(getByRole(app.element as HTMLElement, 'button', { name: 'OpenDyslexic' }).getAttribute('aria-pressed')).toBe('true')
    expect(savePreferences).not.toHaveBeenCalled()
    expect(completeSetup).not.toHaveBeenCalled()
    await app.get('form').trigger('submit')
    await flushPromises()
    await clickButton(app, 'Finish and read')
    expect(savePreferences).toHaveBeenCalledWith(expect.objectContaining({ preferences: expect.objectContaining({ readerFont: 'opendyslexic', browserVoiceURI: voiceURI }) }))
    expect(completeSetup).toHaveBeenCalledOnce()
  })

  it('keeps the saved voice for the comparison sample when going Back without choosing a voice', async () => {
    vi.mocked(api.authStatus).mockResolvedValue({
      state: 'authenticated', user: { ...forced, mustChangePassword: false }
    })
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { browserVoiceURI: voiceURI }, updated_at: 1 })
    const savePreferences = vi.spyOn(api, 'savePreferences').mockImplementation(async value => value)
    const completeSetup = vi.spyOn(api, 'completeSetup').mockResolvedValue(undefined)
    class Utterance {
      voice: SpeechSynthesisVoice | null = null
      constructor(readonly text: string) {}
    }
    const saved = { voiceURI, name: 'English Voice', lang: 'en-US', localService: true, default: false }
    const voices: SpeechSynthesisVoice[] = []
    const speak = vi.fn<(utterance: Utterance) => void>()
    const synthesis = Object.assign(new EventTarget(), { paused: false, getVoices: () => voices, cancel: vi.fn(), speak })
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    vi.stubGlobal('speechSynthesis', synthesis)

    const app = await startApp('/settings')
    document.body.append(app.element)
    await clickButton(app, 'Next')
    // Happy DOM misvalidates decimal range steps, so submit the form directly.
    await app.get('form').trigger('submit')
    await flushPromises()
    expectStep(app, 3)
    expect(app.text()).toContain("This device hasn't listed any voices.")
    voices.push({ ...saved, voiceURI: 'device:default', name: 'Device default', default: true }, saved)
    synthesis.dispatchEvent(new Event('voiceschanged'))
    await flushPromises()
    expect(control<HTMLSelectElement>(app, 'Read-aloud voice').element.value).toBe(voiceURI)

    await clickButton(app, 'Back')
    expectStep(app, 2)
    await clickButton(app, 'Hear this verse')
    expect(speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: READER_FONT_SAMPLE, voice: saved }))
    await app.get('form').trigger('submit')
    await flushPromises()
    await clickButton(app, 'Finish and read')
    expect(savePreferences).not.toHaveBeenCalled()
    expect(completeSetup).toHaveBeenCalledOnce()
  })

  it('uses the explicitly chosen browser default for the verse after going back from voice setup', async () => {
    vi.mocked(api.authStatus).mockResolvedValue({
      state: 'authenticated', user: { ...forced, mustChangePassword: false }
    })
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { browserVoiceURI: voiceURI }, updated_at: 1 })
    const savePreferences = vi.spyOn(api, 'savePreferences').mockImplementation(async (value) => value)
    const completeSetup = vi.spyOn(api, 'completeSetup').mockResolvedValue(undefined)
    class Utterance {
      voice: SpeechSynthesisVoice | null = null
      constructor(readonly text: string) {}
    }
    const voices = [{ voiceURI, name: 'English Voice', lang: 'en-US', default: false, localService: true }]
    const speak = vi.fn<(utterance: Utterance) => void>()
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    vi.stubGlobal('speechSynthesis', { paused: false, getVoices: () => voices, cancel: vi.fn(), speak })

    const app = await startApp('/settings')
    document.body.append(app.element)
    await clickButton(app, 'Next')
    // Happy DOM misvalidates decimal range steps, so submit the form directly.
    await app.get('form').trigger('submit')
    await flushPromises()
    const voicePicker = control<HTMLSelectElement>(app, 'Read-aloud voice')
    await voicePicker.setValue(voiceURI)
    await voicePicker.setValue('')
    await clickButton(app, 'Try it')
    expect(speak).toHaveBeenLastCalledWith(expect.objectContaining({ text: READER_FONT_SAMPLE, voice: null }))

    await clickButton(app, 'Back')
    expectStep(app, 2)
    await clickButton(app, 'Hear this verse')
    expect(speak).toHaveBeenCalledTimes(2)
    expect(speak).toHaveBeenLastCalledWith(expect.objectContaining({ text: READER_FONT_SAMPLE, voice: null }))
    expect(savePreferences).not.toHaveBeenCalled()

    await app.get('form').trigger('submit')
    await flushPromises()
    await clickButton(app, 'Finish and read')
    expect(savePreferences).toHaveBeenCalledWith({ preferences: { browserVoiceURI: null }, updated_at: expect.any(Number) })
    expect(completeSetup).toHaveBeenCalledOnce()
  })

  it('skips all three steps without saving any preference, even after editing each step', async () => {
    vi.mocked(api.authStatus).mockResolvedValue({
      state: 'authenticated', user: { ...forced, mustChangePassword: false }
    })
    const savePreferences = vi.spyOn(api, 'savePreferences').mockImplementation(async (value) => value)
    const completeSetup = vi.spyOn(api, 'completeSetup').mockResolvedValue(undefined)
    const app = await startApp('/settings')
    document.body.append(app.element)

    expectStep(app, 1)
    await control<HTMLSelectElement>(app, 'Bible translation').setValue('KJV')
    await clickButton(app, 'Skip')
    expectStep(app, 2)
    await control<HTMLInputElement>(app, 'Text size').setValue('1.4')
    await control<HTMLInputElement>(app, 'Extra spacing between letters and words').setValue(true)
    await clickButton(app, 'Lexend')
    await clickButton(app, 'Skip')
    expectStep(app, 3)
    await control<HTMLSelectElement>(app, 'Read-aloud voice').setValue(voiceURI)
    expect(completeSetup).not.toHaveBeenCalled()
    await clickButton(app, 'Skip')

    expect(savePreferences).not.toHaveBeenCalled()
    expect(completeSetup).toHaveBeenCalledTimes(1)
    expect(useSettings().$state).toMatchObject({
      defaultModuleName: null, textScale: 1, extraSpacing: false, readerFont: null, browserVoiceURI: null
    })
    expect(useReader().moduleName).toBe('WEB')
    expect(router.currentRoute.value.name).toBe('read')
    expect(app.findComponent(ReadScreen).exists()).toBe(true)
  })
})

describe('reading comfort', () => {
  it('applies each appearance choice and keeps Scripture left-aligned at every reader text size and spacing', async () => {
    const themes = [
      { name: 'Paper', background: '#F6F2EA' },
      { name: 'Cream', background: '#F7EED3' },
      { name: 'Soft blue', background: '#E4ECF4' },
      { name: 'Ink', background: '#171310' }
    ]
    vi.mocked(api.chapter).mockResolvedValue({
      ...passage(1), verses: [
        { n: 1, text: 'In the beginning, God created the heavens and the earth.', segments: [], notes: [], crossReferences: [] }
      ]
    })
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [], highlights: [] })
    // Vitest stubs component CSS. Load the reader stylesheet to exercise the cascade.
    const source = new DOMParser().parseFromString(readScreenSource, 'text/html')
    const style = document.createElement('style')
    style.textContent = source.querySelector('style[scoped]')!.textContent
    document.head.append(style)
    try {
      const app = await startApp('/settings')
      document.body.append(app.element)
      const themeButton = (name: string) => getByRole(app.element as HTMLElement, 'button', { name })
      expect(themeButton('Paper').getAttribute('aria-pressed')).toBe('true')

      for (const { name, background } of themes) {
        themeButton(name).click()
        await nextTick()
        for (const choice of themes) {
          expect(themeButton(choice.name).getAttribute('aria-pressed')).toBe(String(choice.name === name))
        }
        expect(document.documentElement.style.getPropertyValue('--paper')).toBe(background)

        await router.push('/read')
        await flushPromises()
        const prose = app.get('[data-selection-text]').element
        expect(prose.textContent).toContain('In the beginning')
        for (let percent = 90; percent <= 140; percent += 5) {
          for (const extraSpacing of [false, true]) {
            useSettings().$patch({ textScale: percent / 100, extraSpacing })
            await nextTick()
            expect(getComputedStyle(prose).textAlign, `${name}, ${percent}%, extra spacing ${extraSpacing}`).toBe('left')
          }
        }
        await router.push('/settings')
        await flushPromises()
      }
    } finally {
      style.remove()
    }
  })
})

describe('global Study partner', () => {
  async function openPartnerCitations(width: number, focusOpener = true) {
    const matchMedia = window.matchMedia.bind(window)
    if (width === 390) vi.spyOn(window, 'matchMedia').mockImplementation(query =>
      matchMedia(query === '(max-width: 768px)' ? '(min-width: 0px)' : query)
    )
    vi.mocked(api.chapter).mockImplementation(async (_module, _book, chapter) => passage(chapter))
    vi.mocked(api.aiProvider).mockResolvedValue({ available: true })
    const app = await startApp('/read/WEB/Gen/1')
    document.body.append(app.element)
    const chats = useChatConversations()
    const chapters = [2, 3, 4, 5]
    const labels = chapters.map(chapter => `Genesis ${chapter}:2`)
    const opener = app.get<HTMLButtonElement>('.global-toolbar button')
    chats.activeId = 'saved'
    chats.current = { id: 'saved', title: 'Saved', createdAt: 1, updatedAt: 1, messages: [{
      id: 'reply', role: 'assistant', content: labels.join(', '), passage: null, replyToMessageId: null,
      status: 'completed', error: null, createdAt: 1, updatedAt: 1,
      citations: labels.map(label => ({ label, sourceId: 'S1' }))
    }] }
    chats.draft = 'Unfinished question'
    if (focusOpener) opener.element.focus()
    else expect(document.activeElement).toBe(document.body)
    await opener.trigger('click')
    await flushPromises()
    const partner = document.getElementById('study-partner')!
    const body = partner.querySelector<HTMLElement>('.partner-body')!
    const links = Array.from(body.querySelectorAll<HTMLAnchorElement>('a.scripture-reference'))
    expect(links.map(link => link.textContent)).toEqual(labels)
    return { app, chapters, chats, opener, partner, body, links }
  }

  it('keeps a single stateful toolbar toggle through repeated opens, shortcut closes and navigation', async () => {
    const app = await startApp()
    const toggle = app.get('.global-toolbar button')
    const slot = app.get('.partner-slot').element
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(app.findAll('[aria-controls="study-partner"]')).toHaveLength(1)
      expect(toggle.attributes('aria-expanded')).toBe('false')
      expect(toggle.classes()).not.toContain('active')
      await toggle.trigger('click')
      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(toggle.classes()).toContain('active')
      expect(app.get('.partner-slot').element).toBe(slot)
      await router.push(attempt % 2 === 0 ? '/search' : '/read')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Y', ctrlKey: true, shiftKey: true }))
      await flushPromises()
      expect(app.find('#study-partner').exists()).toBe(false)
      expect(app.get('.partner-slot').element).toBe(slot)
    }
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.classes()).not.toContain('active')
  })

  it('updates context with drawer focus and clears it during a failed chapter load', async () => {
    vi.mocked(api.chapter).mockResolvedValue({
      ...passage(1), verses: [
        { n: 1, text: 'In the beginning, God created the heavens and the earth.', segments: [], notes: [], crossReferences: [] },
        { n: 2, text: 'The earth was formless and empty.', segments: [], notes: [], crossReferences: [] }
      ]
    })
    const app = await startApp()
    // Attach the already-mounted app so native Range can select its real verse prose.
    document.body.append(app.element)
    await app.get('.global-toolbar button').trigger('click')
    ;(app.get('.close-partner').element as HTMLElement).focus()
    const prose = app.findAll('[data-selection-text]')[1].element
    const range = document.createRange()
    range.selectNodeContents(prose)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
    expect(app.get('.current-context').text()).toBe('Context · Genesis 1:2 · WEB')
    expect(document.activeElement).toBe(app.get('.close-partner').element)
    useAiProvider().available = true
    useAiProvider().provider = { kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'configured', hasApiKey: false }
    useChatConversations().draft = 'Explain this passage'
    await flushPromises()
    expect(app.get('[aria-label="Send question"]').attributes('disabled')).toBeUndefined()

    const chapter = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockReturnValueOnce(chapter.promise)
    const loading = useReader().setChapter(2)
    await flushPromises()
    expect(app.get('.current-context').text()).toContain('No passage context available')
    chapter.reject(new Error('Chapter offline'))
    await loading
    await flushPromises()
    expect(app.get('.current-context').text()).toContain('No passage context available')
    expect(app.get('[aria-label="Send question"]').attributes('disabled')).toBeDefined()
    window.getSelection()!.removeAllRanges()
  })

  it('keeps one conversation and draft through every page, including Study, and remembers a closed drawer', async () => {
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [], highlights: [] })
    const app = await startApp()
    const chats = useChatConversations()
    chats.activeId = 'saved'
    chats.current = { id: 'saved', title: 'Saved', createdAt: 1, updatedAt: 1, messages: [] }
    chats.draft = 'Unfinished question'
    await app.get('.global-toolbar button').trigger('click')
    useReadingPlan().enabled = true
    for (const path of ['/search', '/library', '/journal', '/settings', '/study', '/plan', '/read']) {
      await router.push(path)
      await flushPromises()
      expect(app.findAll('.partner')).toHaveLength(1)
      expect(app.get('.global-toolbar button').attributes('aria-expanded')).toBe('true')
      expect(chats.activeId).toBe('saved')
      expect(chats.draft).toBe('Unfinished question')
    }
    await app.get('.close-partner').trigger('click')
    await router.push('/search')
    await flushPromises()
    expect(app.find('.partner').exists()).toBe(false)
    expect(JSON.parse(localStorage.getItem('sword.settings.v1:reader')!).preferences.studyPartnerOpen).toBe(false)
    await app.get('.global-toolbar button').trigger('click')
    expect(chats.activeId).toBe('saved')
    expect(chats.draft).toBe('Unfinished question')
  })

  it.each([1280, 390])('keeps one conversation open through four Reader citations at %ipx', async width => {
    const { app, chapters, chats, opener, partner, body, links } = await openPartnerCitations(width)
    for (const [index, link] of links.entries()) {
      if (width === 390 && index === 1) {
        // Reproduce a tap after the swipe which delivers touch events and no click.
        const point = { identifier: 2, clientX: 100, clientY: 230 } as Touch
        const start = () => link.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [point] }))
        const end = () => link.dispatchEvent(new TouchEvent('touchend', {
          bubbles: true, cancelable: true, changedTouches: [point]
        }))
        start()
        link.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [{ ...point, clientY: 190 }] }))
        expect(end()).toBe(true)
        await flushPromises()
        expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2/2')
        start()
        expect(end()).toBe(false)
      } else link.click()
      await flushPromises()
      expect(router.currentRoute.value.path).toBe(`/read/WEB/Gen/${chapters[index]}/2`)
      expect(opener.attributes('aria-expanded')).toBe('true')
      if (width === 390) {
        const expand = partner.querySelector<HTMLButtonElement>('.partner-expand')!
        expect(document.activeElement).toBe(expand)
        expect(document.querySelector('[role="dialog"]')).toBeNull()
        expect(app.element.closest('[inert]')).toBeNull()
        if (index === 0) {
          const start = { identifier: 1, clientX: 110, clientY: 730 }
          const end = { ...start, clientY: 665 }
          expand.dispatchEvent(new TouchEvent('touchstart', { touches: [start as Touch] }))
          const move = new TouchEvent('touchmove', { touches: [end as Touch], cancelable: true })
          expand.dispatchEvent(move)
          expect(move.defaultPrevented).toBe(true)
          expand.dispatchEvent(new TouchEvent('touchend', { changedTouches: [end as Touch], cancelable: true }))
        } else expand.click()
        await flushPromises()
        expect(partner.closest('[role="dialog"]')).not.toBeNull()
      }
      expect(document.activeElement).toBe(link)
      expect(partner.querySelector('.partner-body')).toBe(body)
      expect(chats.activeId).toBe('saved')
      expect(partner.querySelector('input')?.value).toBe('Unfinished question')
    }
    partner.querySelector<HTMLButtonElement>('.close-partner')!.click()
    await flushPromises()
    expect(opener.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(opener.element)
  })

  it.each(['peek', 'expanded'])('restores toolbar focus after opening from body and closing from %s', async closeFrom => {
    const { opener, partner, links } = await openPartnerCitations(390, false)
    links[0].click()
    await flushPromises()
    const expand = within(partner).getByRole('button', { name: 'Expand study partner' })
    expect(document.activeElement).toBe(expand)
    if (closeFrom === 'expanded') {
      expand.click()
      await flushPromises()
      expect(document.activeElement).toBe(links[0])
    }
    const close = closeFrom === 'peek' ? '.partner-peek-close' : '.close-partner'
    partner.querySelector<HTMLButtonElement>(close)!.click()
    await flushPromises()
    expect(opener.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(opener.element)
  })

  it('keeps both peek controls in the Tab order with Passage tools open and yields to More', async () => {
    const { app, links, partner } = await openPartnerCitations(390)
    links[0].click()
    await flushPromises()
    const tools = app.get<HTMLElement>('#passage-tools')
    const expand = within(partner).getByRole('button', { name: 'Expand study partner' })
    const close = partner.querySelector<HTMLButtonElement>('.partner-peek-close')!
    expect(tools.classes()).not.toContain('open')
    expect(document.activeElement).toBe(expand)
    await app.get('.tools-toggle').trigger('click')
    await flushPromises()
    expect(tools.classes()).toContain('open')
    const toolsClose = within(tools.element).getByRole('button', { name: 'Close passage tools' })
    // Happy DOM has no layout. Give the visible controls geometry for the Reader's Tab handler.
    for (const button of [toolsClose, expand, close]) {
      button.style.visibility = 'visible'
      vi.spyOn(button, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 44, 44)] as unknown as DOMRectList)
    }
    const user = userEvent.setup()
    expect(document.activeElement).toBe(toolsClose)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(close)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(expand)
    await user.tab()
    expect(document.activeElement).toBe(close)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(expand)
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(toolsClose)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(close)

    const more = within(app.element as HTMLElement).getByRole('button', { name: 'More' })
    await user.click(more)
    await flushPromises()
    const dialog = getByRole(document.body, 'dialog', { name: 'More' })
    expect(partner.closest('[inert]')).not.toBeNull()
    expect(dialog.contains(document.activeElement)).toBe(true)
    await user.tab()
    expect(dialog.contains(document.activeElement)).toBe(true)
    await user.tab({ shift: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
    await user.keyboard('{Escape}')
    await flushPromises()
    expect(dialog.isConnected).toBe(false)
    expect(document.activeElement).toBe(more)
    expect(tools.classes()).toContain('open')
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(close)
  })

  it.each(['resolves', 'rejects'])('ignores an older citation that %s after a newer one opens', async settle => {
    const { chats, opener, partner, body, links } = await openPartnerCitations(1280)
    const older = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockImplementation(async (_module, _book, chapter) => {
      if (chapter === 2) return older.promise
      if (chapter === 4) throw new Error('Chapter offline')
      return passage(chapter)
    })
    body.scrollTop = 57
    links[0].focus()
    links[0].click()
    links[1].focus()
    links[1].click()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/3/2')
    expect(document.activeElement).toBe(links[1])
    if (settle === 'resolves') older.resolve(passage(2))
    else older.reject(new Error('Chapter offline'))
    await flushPromises()

    expect(partner.querySelector('.reference-error')).toBeNull()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/3/2')
    expect(useReader().selectedVerse).toBe(2)
    expect(document.activeElement).toBe(links[1])
    expect(opener.attributes('aria-expanded')).toBe('true')
    expect(chats.activeId).toBe('saved')
    expect(body.scrollTop).toBe(57)
    expect(within(partner).getByRole<HTMLInputElement>('textbox', { name: 'Ask the study partner' }).value)
      .toBe('Unfinished question')

    links[2].focus()
    links[2].click()
    await flushPromises()
    expect(partner.querySelector('.reference-error')?.textContent?.trim()).toBe('This reference is not available in WEB.')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/3/2')
    expect(document.activeElement).toBe(links[2])
  })

  describe('citation route ownership', () => {
    const anchorKey = `sword.reader.return.v1:${user.id}`

    beforeEach(() => {
      sessionStorage.removeItem(anchorKey)
      vi.spyOn(api, 'crossReferenceMap').mockResolvedValue({ nodes: [], edges: [], totalLinks: 0, matchedLinks: 0 })
      vi.spyOn(api, 'mapSimilarity').mockResolvedValue({ state: 'ready', distances: [] })
    })

    afterEach(() => {
      sessionStorage.removeItem(anchorKey)
    })

    it.each([
      { settle: 'resolves', goBack: false, detour: false },
      { settle: 'rejects', goBack: false, detour: true },
      { settle: 'resolves', goBack: true, detour: false },
      { settle: 'rejects', goBack: true, detour: false }
    ])('ignores a citation that $settle after moving to Map (Back=$goBack)', async ({ settle, goBack, detour }) => {
      const { app, partner, links } = await openPartnerCitations(1280)
      if (detour) {
        links[0].click()
        await flushPromises()
        expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2/2')
        expect(useReader().returnAnchor).not.toBeNull()
      }
      const source = router.currentRoute.value
      const passageBefore = useReader().loadedPassage
      const anchor = useReader().returnAnchor
      const storedAnchor = sessionStorage.getItem(anchorKey)
      const pending = deferred<ChapterPayload>()
      vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
      links[1].click()
      expect(api.chapter).toHaveBeenLastCalledWith('WEB', 'Gen', 3)

      await router.push({ name: 'map' })
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/map')
      expect(app.get('.partner').element).toBe(partner.querySelector('.partner'))
      if (goBack) {
        router.back()
        await flushPromises()
        expect(router.currentRoute.value.path).toBe(source.path)
        expect(router.currentRoute.value).not.toBe(source)
      }
      const destination = router.currentRoute.value.path

      if (settle === 'resolves') pending.resolve(passage(3))
      else pending.reject(new Error('Chapter offline'))
      await flushPromises()

      expect.soft(router.currentRoute.value.path).toBe(destination)
      expect.soft(useReader().loadedPassage).toBe(passageBefore)
      expect.soft(useReader().returnAnchor).toBe(anchor)
      expect.soft(sessionStorage.getItem(anchorKey)).toBe(storedAnchor)
      expect.soft(partner.querySelector('.reference-error')).toBeNull()
    })

    it('opens a citation started on Map while that route is still current', async () => {
      const { partner, links } = await openPartnerCitations(1280)
      await router.push({ name: 'map' })
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/map')
      const pending = deferred<ChapterPayload>()
      vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
      links[1].focus()
      await userEvent.setup().keyboard('{Enter}')
      expect(api.chapter).toHaveBeenLastCalledWith('WEB', 'Gen', 3)

      pending.resolve(passage(3))
      await flushPromises()

      expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/3/2')
      expect(useReader().selectedVerse).toBe(2)
      expect(partner.querySelector('.reference-error')).toBeNull()
      expect(document.activeElement).toBe(links[1])
    })
  })

  it.each(['resolves', 'rejects'])('ignores a citation that %s while Next chapter is pending', async settle => {
    const { app, chats, opener, partner, body, links } = await openPartnerCitations(1280)
    const citation = deferred<ChapterPayload>()
    const destination = deferred<ChapterPayload>()
    const read = vi.mocked(api.chapter)
    read.mockClear()
    read.mockImplementation(async (_module, _book, chapter) => {
      if (chapter === 5) return citation.promise
      if (chapter === 2) return destination.promise
      return passage(chapter)
    })
    body.scrollTop = 57
    const user = userEvent.setup()
    const navigation = within(app.element as HTMLElement).getByRole('navigation', { name: 'Chapter navigation above passage' })
    const next = within(navigation).getByRole('button', { name: /Next chapter/ })
    await user.click(links[3])
    await user.click(next)
    expect(read.mock.calls.map(call => call[2])).toEqual([5, 2])
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')

    if (settle === 'resolves') citation.resolve(passage(5))
    else citation.reject(new Error('Chapter offline'))
    await flushPromises()
    expect(partner.querySelector('.reference-error')?.textContent?.trim() ?? null).toBeNull()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')

    destination.resolve(passage(2))
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2')
    expect(useReader().loadedPassage?.chapter).toBe(2)
    expect(document.activeElement).toBe(next)
    expect(partner.querySelector('.reference-error')).toBeNull()
    expect(opener.attributes('aria-expanded')).toBe('true')
    expect(chats.activeId).toBe('saved')
    expect(chats.draft).toBe('Unfinished question')
    expect(body.scrollTop).toBe(57)
  })

  it('updates the live context chip and sends the latest passage without losing a failed request', async () => {
    vi.mocked(api.chapter).mockImplementation(async (module, _book, chapter) => ({
      ...passage(chapter, module),
      verses: [{ n: 1, text: 'In the beginning, God created the heavens and the earth.', segments: [], notes: [], crossReferences: [] }]
    }))
    const app = await startApp()
    useAiProvider().available = true
    useAiProvider().provider = { kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'configured', hasApiKey: false }
    const chats = useChatConversations()
    const send = vi.spyOn(chats, 'send').mockImplementation(async () => { chats.error = 'Provider offline' })
    await app.get('.global-toolbar button').trigger('click')
    const chip = () => app.get('.current-context')
    expect(chip().attributes('role')).toBe('status')
    expect(chip().text()).toBe('Context · Genesis 1 · WEB')
    await router.push('/read/WEB/Gen/2/1')
    await flushPromises()
    expect(chip().text()).toBe('Context · Genesis 2:1 · WEB')
    await router.push('/search')
    await app.get('[aria-label="Ask the study partner"]').setValue('What does this mean?')
    await app.get('.composer').trigger('submit')
    expect(send).toHaveBeenCalledWith({
      reference: 'Genesis 2:1', module: 'WEB', content: '1. In the beginning, God created the heavens and the earth.'
    }, { alwaysCite: true, drawApocrypha: true })
    expect(app.get('.chat-error').text()).toBe('Provider offline')
    await app.get('.close-partner').trigger('click')
    await app.get('.global-toolbar button').trigger('click')
    expect(app.get('.chat-error').text()).toBe('Provider offline')
    expect(chats.draft).toBe('What does this mean?')
  })

  it('restores the account preference and clears private chat state when switching accounts', async () => {
    vi.mocked(api.preferences).mockResolvedValueOnce({ preferences: { studyPartnerOpen: true }, updated_at: 100 })
    const app = await startApp()
    expect(app.find('.partner').exists()).toBe(true)
    useChatConversations().draft = 'Private question'
    useAuth().user = { ...user, id: 'different-reader' }
    await flushPromises()
    expect(app.find('.partner').exists()).toBe(false)
    expect(useChatConversations().draft).toBe('')
    expect(app.text()).not.toContain('Private question')
  })
})

it('keeps the Library inside the single app-shell main landmark', async () => {
  const app = await startApp('/library')
  const view = within(app.element)
  const main = view.getByRole('main')
  expect(main.classList.contains('app-main')).toBe(true)
  expect(within(main).getByRole('heading', { level: 1, name: 'Build your study corpus' })).toBeDefined()
  expect(within(main).getAllByRole('article')).not.toHaveLength(0)
})

describe('general-book reader navigation', () => {
  const enochEntries: GeneralBookEntry[] = [
    { key: '/Enoch/Chapter I', title: 'Chapter I', content: 'First Enoch entry', depth: 1 },
    { key: '/Enoch/Chapter II & III', title: 'Chapter II & III', content: 'Second Enoch entry', depth: 1 },
    { key: '/Enoch/Chapter IV', title: 'Chapter IV', content: 'Last Enoch entry', depth: 1 }
  ]
  const jubileesEntry: GeneralBookEntry = {
    key: '/Jubilees/Chapter I', title: 'Chapter I', content: 'First Jubilees entry', depth: 1
  }

  function generalBook(name: string, installed: boolean): ModuleInfo {
    return {
      ...pathologicalModule,
      id: name,
      name,
      description: `The Book of ${name}`,
      type: 'GENBOOK',
      kind: 'general-book',
      collection: 'ancient-writings',
      coverage: [],
      installed
    }
  }

  beforeEach(() => {
    vi.mocked(api.catalog).mockResolvedValue({
      modules: [
        { ...pathologicalModule, id: 'WEB', name: 'WEB', installed: true },
        generalBook('Enoch', true),
        generalBook('Jubilees', true),
        generalBook('Other', false)
      ],
      diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 }
    })
    vi.spyOn(api, 'generalBookEntries').mockImplementation(async (name) => {
      if (name === 'Enoch') return enochEntries
      if (name === 'Jubilees') return [jubileesEntry]
      throw new Error(`Unexpected general-book request for ${name}`)
    })
  })

  it('reads installed ancient writings from Library and navigates books and entries', async () => {
    const app = await startApp('/library')
    document.body.append(app.element)
    const user = userEvent.setup()
    const view = within(app.element)

    await user.click(view.getByRole('button', { name: 'Ancient writings' }))
    const cards = view.getAllByRole('article')
    const enoch = cards.find((card) => within(card).queryByRole('heading', { name: 'The Book of Enoch' }))!
    const other = cards.find((card) => within(card).queryByRole('heading', { name: 'The Book of Other' }))!
    expect(within(other).queryByRole('button', { name: 'Read' })).toBeNull()
    expect(view.getByRole('note').textContent).toMatch(/1–3 Meqabyan.*not published/)
    await user.click(within(enoch).getByRole('button', { name: 'Read' }))
    await vi.waitFor(() => expect(view.getByRole('heading', { name: 'Chapter I' })).toBeDefined())

    expect(router.currentRoute.value.path).toBe('/books/Enoch')
    expect(view.getByText('First Enoch entry')).toBeDefined()
    const previous = view.getByRole<HTMLButtonElement>('button', { name: /^Previous entry/ })
    const next = view.getByRole<HTMLButtonElement>('button', { name: /^Next entry/ })
    expect(previous.disabled).toBe(true)
    await user.click(next)
    await flushPromises()
    expect(router.currentRoute.value.query.entry).toBe(enochEntries[1].key)
    expect(view.getByText('Second Enoch entry')).toBeDefined()
    await user.click(previous)
    await flushPromises()
    expect(view.getByText('First Enoch entry')).toBeDefined()

    await user.selectOptions(view.getByRole('combobox', { name: 'Choose entry' }), enochEntries[2].key)
    await flushPromises()
    expect(view.getByText('Last Enoch entry')).toBeDefined()
    expect(next.disabled).toBe(true)
    expect(api.generalBookEntries).toHaveBeenCalledExactlyOnceWith('Enoch')

    const bookPicker = view.getByRole<HTMLSelectElement>('combobox', { name: 'Choose ancient writing' })
    expect(Array.from(bookPicker.options, (option) => option.value)).toEqual(['Enoch', 'Jubilees'])
    await user.selectOptions(bookPicker, 'Jubilees')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/books/Jubilees')
    expect(router.currentRoute.value.query.entry).toBeUndefined()
    expect(view.getByText('First Jubilees entry')).toBeDefined()
    expect(api.generalBookEntries).toHaveBeenLastCalledWith('Jubilees')

    await navigate(app, 'Read')
    expect(router.currentRoute.value.name).toBe('read')
    expect(app.getComponent(ReadScreen).get('h1').text()).toBe('Genesis 1')
  })

  it('opens the matching entry from Search and preserves the results on Back', async () => {
    const { key, title, content } = enochEntries[1]
    vi.spyOn(api, 'search').mockResolvedValue([{ kind: 'general-book', module: 'Enoch', key, title, content }])
    const app = await startApp('/search')
    await app.get('input.query').setValue('enoch')
    await app.get('input.query').trigger('keydown.enter')
    await flushPromises()
    await app.get('button.result').trigger('click')
    await vi.waitFor(() => expect(app.find('.book-screen h1').text()).toBe(title))

    expect(router.currentRoute.value.path).toBe('/books/Enoch')
    expect(router.currentRoute.value.query.entry).toBe(key)
    expect(app.get('.book-screen article').text()).toContain(content)
    expect(api.generalBookEntries).toHaveBeenCalledExactlyOnceWith('Enoch')

    router.back()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/search')
    expect(app.get('button.result').text()).toContain(title)
    expect(api.search).toHaveBeenCalledOnce()
  })
})

describe('Simple mode navigation', () => {
  const speak = vi.fn()

  beforeEach(() => {
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { simpleMode: true }, updated_at: 10 })
    vi.mocked(api.readingCursor).mockResolvedValue({ moduleName: 'WEB', book: 'Gen', chapter: 1, updated_at: 10 })
    vi.mocked(api.chapter).mockImplementation(async (_module, _book, chapter) => simplePassage(chapter))
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [], highlights: [] })
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    speak.mockClear()
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      constructor(readonly text: string) {}
    })
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn() })
  })

  function simplePassage(chapter: number): ChapterPayload {
    const data = passage(chapter)
    data.verses[0]!.text = `Text of Genesis ${chapter}`
    return data
  }

  function button(app: VueWrapper, name: string) {
    return new DOMWrapper(getByRole<HTMLButtonElement>(app.element, 'button', { name }))
  }

  async function listenWhileChapterLoads(app: VueWrapper) {
    const pending = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
    const loading = useReader().setChapter(2)
    expect(api.chapter).toHaveBeenLastCalledWith('WEB', 'Gen', 2)
    await button(app, 'Listen').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('read')
    expect(useReader().loadingChapter).toBe(true)
    expect(speak).not.toHaveBeenCalled()
    return async () => {
      pending.resolve(simplePassage(2))
      await loading
      await flushPromises()
    }
  }

  it.each(['/journal', '/settings'])('plays once when the requested passage finishes loading from %s', async (path) => {
    const app = await startApp(path)
    const finishLoading = await listenWhileChapterLoads(app)

    await finishLoading()

    expect(app.get('.read h1').text()).toBe('Genesis 2')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2')
    expect(speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Text of Genesis 2' }))
    expect(button(app, 'Pause').element.disabled).toBe(false)
  })

  it.each(['Cancel listening', 'Notes'])('discards pending playback when the user chooses %s', async (action) => {
    const app = await startApp('/journal')
    const finishLoading = await listenWhileChapterLoads(app)

    await button(app, action).trigger('click')
    await flushPromises()
    await finishLoading()
    if (action === 'Notes') await button(app, 'Read').trigger('click')
    await flushPromises()

    expect(app.get('.read h1').text()).toBe('Genesis 2')
    expect(speak).not.toHaveBeenCalled()
    expect(button(app, 'Listen').element.disabled).toBe(false)
  })

  it('cancels pending playback when the reader changes chapters', async () => {
    const app = await startApp('/journal')
    const finishLoading = await listenWhileChapterLoads(app)
    const next = app.get('.chapter-nav-top [aria-label="Next chapter: Genesis 3"]')

    await next.trigger('click')
    await flushPromises()
    await finishLoading()

    expect(app.get('.read h1').text()).toBe('Genesis 3')
    expect(speak).not.toHaveBeenCalled()
    expect(button(app, 'Listen').element.disabled).toBe(false)
  })

  function expectListenUnavailable(app: VueWrapper, message: string) {
    expect(app.findAll('[role="status"]').map((status) => status.text())).toContain(message)
    expect(button(app, 'Listen').element.disabled).toBe(true)
    expect(queryByRole(app.element, 'button', { name: 'Cancel listening' })).toBeNull()
    expect(speak).not.toHaveBeenCalled()
  }

  it('clears pending playback when no voice is available after loading', async () => {
    vi.stubGlobal('speechSynthesis', undefined)
    const app = await startApp('/journal')
    const finishLoading = await listenWhileChapterLoads(app)

    await finishLoading()

    expectListenUnavailable(app, 'Could not start listening. Choose a voice in Settings.')
  })

  it('clears pending playback when the chapter fails to load', async () => {
    const app = await startApp('/journal')
    const pending = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
    const loading = useReader().setChapter(2)
    await button(app, 'Listen').trigger('click')
    await flushPromises()
    expect(button(app, 'Cancel listening').element.disabled).toBe(false)

    pending.reject(new Error('Chapter request failed'))
    await loading
    await flushPromises()

    expectListenUnavailable(app, 'Could not start listening because the chapter failed to load.')
  })

  it('clears pending playback when a scheduled reading is opening', async () => {
    vi.spyOn(scheduledReading, 'useScheduledReading').mockReturnValue({
      requested: ref({ book: 'Gen', chapter: 2 }),
      requestedLabel: computed(() => 'Genesis 2'),
      error: ref(null),
      open: vi.fn()
    })
    const app = await startApp('/journal')

    await button(app, 'Listen').trigger('click')
    await flushPromises()

    expectListenUnavailable(app, 'Could not start listening while a scheduled reading is opening.')
  })

  it('keeps a cold Listen request while the first passage is discovered', async () => {
    const installed = await api.catalog()
    vi.mocked(api.catalog).mockResolvedValueOnce({ ...installed, modules: [] })
    const app = await startApp('/journal')
    const reader = useReader()
    expect(router.currentRoute.value.name).toBe('journal')
    expect(reader.loadedPassage).toBeNull()
    expect(reader.book).toBeNull()

    const books = await api.books('WEB')
    const discovery = deferred<typeof books>()
    const chapter = deferred<ChapterPayload>()
    vi.mocked(api.books).mockReturnValueOnce(discovery.promise)
    vi.mocked(api.chapter).mockReturnValueOnce(chapter.promise)
    await useLibrary().load(true)
    expect(reader.loadingChapter).toBe(true)

    await button(app, 'Listen').trigger('click')
    await flushPromises()
    discovery.resolve(books)
    await flushPromises()
    expect(reader.book).toBe('Gen')
    expect(button(app, 'Cancel listening').element.disabled).toBe(false)
    chapter.resolve(simplePassage(1))
    await flushPromises()

    expect(speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Text of Genesis 1' }))
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')
  })

  it('opens a delayed Today’s reading from Read and updates the passage URL', async () => {
    vi.mocked(readingPlanDb.get).mockResolvedValue({ id: 'plan', enabled: true, startDate: null, completed: [] })
    const app = await startApp('/read/WEB/Gen/2')
    const pending = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
    const today = button(app, "Today's reading")

    await today.trigger('click')
    await flushPromises()
    expect(api.chapter).toHaveBeenLastCalledWith('WEB', 'Gen', 1)
    expect(today.element.disabled).toBe(true)
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2')

    pending.resolve(simplePassage(1))
    await flushPromises()

    expect(app.get('.read h1').text()).toBe('Genesis 1')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')
    expect(today.element.disabled).toBe(false)
    expect(button(app, 'Listen').element.disabled).toBe(false)
    expect(app.text()).not.toContain('Opening today’s reading…')
  })

  it('clears a pending Today’s reading when the reader navigates to a different chapter', async () => {
    vi.mocked(readingPlanDb.get).mockResolvedValue({ id: 'plan', enabled: true, startDate: null, completed: [] })
    const app = await startApp('/read/WEB/Gen/2')
    const pending = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
    const today = button(app, "Today's reading")

    await today.trigger('click')
    await flushPromises()
    expect(api.chapter).toHaveBeenLastCalledWith('WEB', 'Gen', 1)
    expect(today.element.disabled).toBe(true)
    expect(button(app, 'Listen').element.disabled).toBe(true)
    expect(app.text()).toContain('Opening today’s reading…')

    await router.push('/read/WEB/Gen/3')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('read')
    expect(app.get('.read h1').text()).toBe('Genesis 3')
    expect(today.element.disabled).toBe(false)
    expect(button(app, 'Listen').element.disabled).toBe(false)
    expect(app.text()).not.toContain('Opening today’s reading…')

    pending.resolve(simplePassage(1))
    await flushPromises()
    expect(app.get('.read h1').text()).toBe('Genesis 3')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/3')
  })
})

describe('hash navigation and passage URLs', () => {
  beforeEach(() => {
    vi.mocked(api.chapter).mockImplementation(async (module, _book, chapter) => passage(chapter, module))
  })

  it.each([
    ['ForeignBible', 'Jn'], ['ForeignBible', 'john'], ['ForeignBible', 'John'],
    ['ForeignBible', '1%20John'], ['Geneva%201599', 'Jn.']
  ])('recovers a foreign deep link from %s with book %s before restoring a saved Genesis cursor', async (module, book) => {
    vi.mocked(api.catalog).mockResolvedValue({
      modules: ['WEB', 'LSV'].map((name) => ({ ...pathologicalModule, name, installed: true })),
      diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 }
    })
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { defaultModuleName: 'LSV' }, updated_at: 10 })
    vi.mocked(api.readingCursor).mockResolvedValue({ moduleName: 'WEB', book: 'Gen', chapter: 4, updated_at: 10 })
    const code = book === '1%20John' ? '1John' : 'John'
    const name = code === '1John' ? '1 John' : 'John'
    vi.mocked(api.books).mockResolvedValue([{ code, name, section: 'nt', chapters: 21 }])
    vi.mocked(api.chapter).mockResolvedValue({ ...passage(3, 'LSV'), book: code, bookName: name })

    const app = await startApp(`/read/${module}/${book}/3/1-3`)

    expect(app.get('.read h1').text()).toBe(`${name} 3`)
    expect(app.get('.feature-errors[role="status"]').text()).toContain(`Opened ${name} 3:1–3 in your default translation, LSV.`)
    expect(useReader().selectedVerses).toEqual([1, 2, 3])
    expect(router.currentRoute.value.path).toBe(`/read/LSV/${code}/3/1-3`)
    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('LSV', code, 3)
    expect(JSON.parse(localStorage.getItem('sword.reader.pos.v2:reader')!).book).toBe(code)
  })

  it('resolves an installed translation book alias and replaces the URL with its canonical code', async () => {
    const app = await startApp('/read/WEB/Genesis/2/1-3')
    expect(app.get('.read h1').text()).toBe('Genesis 2')
    expect(app.get('.feature-errors[role="status"]').text()).toContain('Resolved this passage link to Genesis 2:1–3')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2/1-3')
    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('WEB', 'Gen', 2)
  })

  it('recovers a foreign link during navigation and retains its notice after canonicalizing the URL', async () => {
    const app = await startApp()
    await router.push('/read/ForeignBible/Genesis/3/1-3')
    await flushPromises()
    expect(app.get('.read h1').text()).toBe('Genesis 3')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/3/1-3')
    expect(app.get('.feature-errors[role="status"]').text()).toContain('default translation')
    expect(useReader().selectedVerses).toEqual([1, 2, 3])
  })

  it('keeps the current chapter and shows a notice for malformed navigation instead of silently resetting it', async () => {
    const app = await startApp('/read/WEB/Gen/3/1-3')
    await router.push('/read/WEB/Gen/0')
    await flushPromises()
    expect(app.get('.read h1').text()).toBe('Genesis 3')
    expect(app.get('.feature-errors[role="status"]').text()).toContain('This passage link is not available')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/3/1-3')
    expect(api.chapter).toHaveBeenCalledOnce()
  })

  it('opens a hash deep link after a slow newer server cursor instead of displaying or saving that cursor', async () => {
    const saved = deferred<Awaited<ReturnType<typeof api.readingCursor>>>()
    vi.mocked(api.readingCursor).mockReturnValueOnce(saved.promise)
    localStorage.setItem('sword.reader.pos.v2:reader', JSON.stringify({ moduleName: 'WEB', book: 'Gen', chapter: 3, updated_at: 10 }))
    window.history.replaceState(null, '', '/#/read/WEB/Gen/2/1-3')
    const history = createWebHashHistory()
    router = createAppRouter(history)
    wrapper = mount(App, { global: { plugins: [pinia, router] } })
    await flushPromises()
    expect(api.chapter).not.toHaveBeenCalled()
    saved.resolve({ moduleName: 'WEB', book: 'Gen', chapter: 4, updated_at: Date.now() + 1000 })
    await flushPromises()

    expect(wrapper.get('.read h1').text()).toBe('Genesis 2')
    expect(useReader().selectedVerses).toEqual([1, 2, 3])
    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('WEB', 'Gen', 2)
    expect(JSON.parse(localStorage.getItem('sword.reader.pos.v2:reader')!).chapter).toBe(2)
    expect(window.location.hash).toBe('#/read/WEB/Gen/2/1-3')
    expect(window.location.pathname).toBe('/')
  })

  it('restores the saved cursor when there is no explicit passage', async () => {
    vi.mocked(api.readingCursor).mockResolvedValue({ moduleName: 'WEB', book: 'Gen', chapter: 4, updated_at: 10 })
    const app = await startApp('/')
    expect(app.get('.read h1').text()).toBe('Genesis 4')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/4')
  })

  it('opens the member’s saved passage after the admin signs out from Settings in the same browser', async () => {
    const admin = { ...user, id: 'admin', username: 'Admin', role: 'admin' as const }
    vi.mocked(api.authStatus).mockResolvedValue({ state: 'authenticated', user: admin })
    vi.mocked(api.readingCursor)
      .mockResolvedValueOnce({ moduleName: 'WEB', book: 'Gen', chapter: 2, updated_at: 10 })
      .mockResolvedValueOnce({ moduleName: 'WEB', book: 'Gen', chapter: 4, updated_at: 10 })
    vi.spyOn(api, 'users').mockResolvedValue([])
    vi.spyOn(api, 'logout').mockResolvedValue(undefined)
    vi.spyOn(api, 'login').mockResolvedValue(user)
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [], highlights: [] })

    const app = await startApp('/read', createWebHashHistory())
    expect(app.get('.read h1').text()).toBe('Genesis 2')
    await navigate(app, 'Settings')
    await app.findAll('button').find((button) => button.text() === 'Sign out')!.trigger('click')
    await flushPromises()
    expect(window.location.hash).toBe('#/settings')

    await signIn(app)

    expect(window.location.hash).toBe('#/read/WEB/Gen/4')
    expect(app.get('.read h1').text()).toBe('Genesis 4')
    expect(useReader().activeUserId).toBe(user.id)
  })

  it('ignores a leftover passage hash when signing in after an anonymous startup', async () => {
    vi.mocked(api.authStatus).mockResolvedValue({ state: 'anonymous' })
    vi.mocked(api.readingCursor).mockResolvedValue({ moduleName: 'WEB', book: 'Gen', chapter: 4, updated_at: 10 })
    vi.spyOn(api, 'login').mockResolvedValue(user)
    const app = await startApp('/read/WEB/Gen/2/3', createWebHashHistory())
    expect(window.location.hash).toBe('#/read/WEB/Gen/2/3')

    await signIn(app)

    expect(window.location.hash).toBe('#/read/WEB/Gen/4')
    expect(app.get('.read h1').text()).toBe('Genesis 4')
    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('WEB', 'Gen', 4)
  })

  it('lets an explicit translation and verse win over a different saved translation', async () => {
    vi.mocked(api.catalog).mockResolvedValue({
      modules: ['WEB', 'KJV'].map((name) => ({ ...pathologicalModule, id: name, name, installed: true })),
      diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 }
    })
    vi.mocked(api.readingCursor).mockResolvedValue({ moduleName: 'WEB', book: 'Gen', chapter: 4, updated_at: 10 })
    const app = await startApp('/read/KJV/Gen/2/3')
    expect(app.get('.read h1').text()).toBe('Genesis 2')
    expect(useReader().moduleName).toBe('KJV')
    expect(useReader().selectedVerse).toBe(3)
    expect(api.books).toHaveBeenCalledExactlyOnceWith('KJV')
    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('KJV', 'Gen', 2)
    expect(router.currentRoute.value.path).toBe('/read/KJV/Gen/2/3')
  })

  it.each(['books', 'chapter'] as const)('uses the saved passage if a deep link %s request fails at startup', async (method) => {
    vi.mocked(api.readingCursor).mockResolvedValue({ moduleName: 'WEB', book: 'Gen', chapter: 4, updated_at: 10 })
    vi.mocked(api[method]).mockRejectedValueOnce(new Error('Linked passage offline'))
    const app = await startApp('/read/WEB/Gen/2/3')
    expect(app.get('.read h1').text()).toBe('Genesis 4')
    expect(app.find('.personal-error-page').exists()).toBe(false)
    expect(useReader().selectedVerse).toBeNull()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/4')
    expect(JSON.parse(localStorage.getItem('sword.reader.pos.v2:reader')!).chapter).toBe(4)
  })

  it('rejects a verse range with a missing interior verse even when both endpoints exist', async () => {
    vi.mocked(api.chapter).mockImplementation(async (_module, _book, chapter) => {
      const data = passage(chapter)
      if (chapter === 2) data.verses = data.verses.filter((verse) => verse.n !== 2)
      return data
    })
    const app = await startApp('/read/WEB/Gen/2/1-3')
    expectRead(app)
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')
    expect(useReader().selectedVerse).toBeNull()
  })

  it('stays on Plan while an enabled saved record is restoring, then shows its progress', async () => {
    const pending = deferred<Awaited<ReturnType<typeof readingPlanDb.get>>>()
    vi.mocked(readingPlanDb.get).mockReturnValueOnce(pending.promise)
    const save = vi.spyOn(readingPlanDb, 'save').mockResolvedValue(undefined)
    const app = await startApp('/plan')
    expect(router.currentRoute.value.name).toBe('plan')
    expect(app.text()).toContain('Restoring reading plan')
    expect(app.text()).not.toContain('Start the reading plan')
    expect(app.find('.loading-page').exists()).toBe(false)
    pending.resolve({ id: 'plan', enabled: true, startDate: Date.now(), completed: ['Gen/1', 'Gen/2'] })
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('plan')
    expect(app.text()).toContain('2 of 1189 chapters read')
    expect(useReadingPlan().completed).toEqual(new Set(['Gen/1', 'Gen/2']))
    expect(save).not.toHaveBeenCalled()
  })

  it.each([undefined, { id: 'plan', enabled: false, startDate: null, completed: ['Gen/1'] }] as const)('redirects only after a disabled or absent record restores (%j)', async (record) => {
    const pending = deferred<Awaited<ReturnType<typeof readingPlanDb.get>>>()
    vi.mocked(readingPlanDb.get).mockReturnValueOnce(pending.promise)
    const app = await startApp('/plan')
    expect(router.currentRoute.value.name).toBe('plan')
    pending.resolve(record && { ...record, completed: [...record.completed] })
    await flushPromises()
    expectRead(app)
    expect(router.currentRoute.value.name).toBe('read')
  })

  it('distinguishes failed Plan restoration from disabled and supports retry without blocking Read', async () => {
    const retry = deferred<Awaited<ReturnType<typeof readingPlanDb.get>>>()
    vi.mocked(readingPlanDb.get).mockRejectedValueOnce(new Error('Plan storage offline')).mockReturnValueOnce(retry.promise)
    const app = await startApp('/plan')
    expect(router.currentRoute.value.name).toBe('plan')
    expect(app.text()).toContain('Reading plan unavailable: Plan storage offline')
    expect(app.text()).not.toContain('Start the reading plan')
    await navigate(app, 'Read')
    expectRead(app)
    await app.get('.feature-error button').trigger('click')
    expectRead(app)
    retry.resolve({ id: 'plan', enabled: true, startDate: Date.now(), completed: ['Gen/1'] })
    await flushPromises()
    expect(app.find('.feature-error').exists()).toBe(false)
    await navigate(app, 'Plan')
    expect(app.text()).toContain('1 of 1189 chapters read')
  })

  it('disables the Settings plan switch while restoring or failed, preserving saved progress', async () => {
    const pending = deferred<Awaited<ReturnType<typeof readingPlanDb.get>>>()
    const retry = deferred<Awaited<ReturnType<typeof readingPlanDb.get>>>()
    vi.mocked(readingPlanDb.get).mockReturnValueOnce(pending.promise).mockReturnValueOnce(retry.promise)
    const save = vi.spyOn(readingPlanDb, 'save').mockResolvedValue(undefined)
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [], highlights: [] })
    const app = await startApp('/settings')
    const control = app.get<HTMLButtonElement>('[role="switch"][aria-label="Bible in a year"]')
    expect(control.element.disabled).toBe(true)
    await control.trigger('click')
    expect(save).not.toHaveBeenCalled()
    pending.reject(new Error('Plan storage offline'))
    await flushPromises()
    expect(control.element.disabled).toBe(true)
    await control.trigger('click')
    expect(save).not.toHaveBeenCalled()
    await app.get('.feature-error button').trigger('click')
    expect(control.element.disabled).toBe(true)
    const completed = ['Gen/1', 'Gen/2']
    retry.resolve({ id: 'plan', enabled: true, startDate: Date.now(), completed })
    await flushPromises()
    expect(control.element.disabled).toBe(false)
    expect(control.attributes('aria-checked')).toBe('true')
    await control.trigger('click')
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ enabled: false, completed }))
  })

  it('falls back from a direct Plan link when the reading plan is disabled', async () => {
    const app = await startApp('/plan')
    expectRead(app)
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')
    expect(app.findAll('.rail-btn').some((button) => button.text() === 'Plan')).toBe(false)
  })

  it.each(['read', 'plan'] as const)('preserves the last passage when a scheduled reading fails from %s', async (screen) => {
    const john = { code: 'John', name: 'John', section: 'nt' as const, chapters: 21 }
    const genesis = { code: 'Gen', name: 'Genesis', section: 'ot' as const, chapters: 50 }
    vi.mocked(api.books).mockResolvedValue([john])
    vi.mocked(api.chapter).mockResolvedValue({ ...passage(1), book: 'John', bookName: 'John' })
    const app = await startApp('/read/WEB/John/1')
    const reader = useReader()
    const plan = useReadingPlan()
    vi.spyOn(plan, 'persist').mockImplementation(() => {})
    plan.enabled = true
    await flushPromises()
    if (screen === 'plan') await navigate(app, 'Plan')
    else await app.get('[aria-controls="passage-tools"]').trigger('click')

    const cursorKey = 'sword.reader.pos.v2:reader'
    const priorCursor = localStorage.getItem(cursorKey)
    expect(JSON.parse(priorCursor!).book).toBe('John')
    const openToday = () => app.get(screen === 'read' ? '.plan-open' : '.today-open').trigger('click')
    const expectRetained = () => {
      expect(reader.loadedPassage?.book).toBe('John')
      expect(reader.chapter).toBe(1)
      expect(localStorage.getItem(cursorKey)).toBe(priorCursor)
      expect(app.get('.scheduled-error').text()).toContain('Genesis 1')
      expect(app.get('.scheduled-error').text()).toContain('WEB')
      expect(app.get('.scheduled-error button').text()).toContain('translation')
      if (screen === 'read') expect(app.get('.read h1').text()).toBe('John 1')
      else expect(router.currentRoute.value.name).toBe('plan')
    }
    vi.mocked(api.chapter).mockClear()
    await openToday()
    await flushPromises()
    expect(api.chapter).not.toHaveBeenCalled()
    expectRetained()

    reader.books = [john, genesis]
    vi.mocked(api.chapter).mockRejectedValueOnce(new Error('chapter could not be fetched'))
    if (screen === 'plan') await app.get('[aria-label="Open Genesis 1"]').trigger('click')
    else await openToday()
    await flushPromises()
    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('WEB', 'Gen', 1)
    expectRetained()

    plan.markChapterRead('Gen', 1)
    vi.mocked(api.chapter).mockResolvedValueOnce(passage(2))
    await openToday()
    await flushPromises()
    expect(api.chapter).toHaveBeenLastCalledWith('WEB', 'Gen', 2)
    expect(reader.loadedPassage?.book).toBe('Gen')
    expect(reader.loadedPassage?.chapter).toBe(2)
    expect(JSON.parse(localStorage.getItem(cursorKey)!)).toMatchObject({ book: 'Gen', chapter: 2 })
    expect(router.currentRoute.value.name).toBe('read')
    expect(app.find('.scheduled-error').exists()).toBe(false)
  })

  it.each([
    '/unknown', '/read/WEB', '/read/WEB/Gen', '/read/WEB/Gen/0', '/read/WEB/Gen/-1',
    '/read/WEB/Gen/1.5', '/read/WEB/Gen/1e2', '/read/WEB/Gen/9007199254740992',
    '/read/WEB/Gen/1/0', '/read/WEB/Gen/1/3-1', '/read/WEB/Gen/1/1/extra',
    '/read/WEB%2Fother/Gen/1', '/read/WEB/Gen%2Fother/1', '/read/WEB/Gen/1/%ZZ',
    '/read/MISSING/Gen/1', '/read/WEB/Unknown/1', '/read/WEB/Gen/51',
    '/read/WEB/Gen/1/4', '/read/WEB/Gen/1/1-9007199254740991'
  ])('falls back safely for invalid or unavailable route %s', async (path) => {
    const app = await startApp(path)
    expectRead(app)
    expect(useReader().selectedVerse).toBeNull()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')
    expect(vi.mocked(api.chapter).mock.calls.every(([module, book, chapter]) =>
      module === 'WEB' && book === 'Gen' && chapter >= 1 && chapter <= 50)).toBe(true)
  })

  it('replaces an unavailable link with the saved passage instead of persisting invalid input', async () => {
    vi.mocked(api.readingCursor).mockResolvedValue({ moduleName: 'WEB', book: 'Gen', chapter: 4, updated_at: 10 })
    const app = await startApp('/read/WEB/Gen/51')
    expect(app.get('.read h1').text()).toBe('Genesis 4')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/4')
    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('WEB', 'Gen', 4)
  })

  it.each([
    { book: { code: 'Ps', name: 'Psalms', section: 'ot', chapters: 150 }, chapter: 23 },
    { book: { code: 'Jude', name: 'Jude', section: 'nt', chapters: 1 }, chapter: 1 }
  ] as const)('opens $book.name $chapter in one picker pass and returns directly to John 3', async ({ book: target, chapter: targetChapter }) => {
    const books = [
      { code: 'John', name: 'John', section: 'nt', chapters: 21 },
      target
    ] as const
    const cursorKey = 'sword.reader.pos.v2:reader'
    const from = { moduleName: 'WEB', book: 'John', chapter: 3 }
    const destination = deferred<ChapterPayload>()
    vi.mocked(api.books).mockResolvedValue([...books])
    vi.mocked(api.readingCursor).mockResolvedValue({ ...from, updated_at: 10 })
    const loadChapter = vi.mocked(api.chapter).mockImplementation(async (module, book, chapter) => {
      if (book === target.code && chapter === targetChapter) return destination.promise
      return { ...passage(chapter, module), book, bookName: books.find((entry) => entry.code === book)!.name }
    })
    const app = await startApp('/read/WEB/John/3', createWebHashHistory())
    loadChapter.mockClear()

    await app.get('[aria-controls="reader-book-picker"]').trigger('click')
    const picker = app.get('#reader-book-picker')
    await picker.findAll('button.book-item').find((button) => button.text() === target.name)!.trigger('click')
    const chapters = picker.findAll('button.chapter-cell')
    expect(chapters).toHaveLength(target.chapters)
    expect(app.get('.read h1').text()).toBe('John 3')
    expect(router.currentRoute.value.path).toBe('/read/WEB/John/3')
    expect(loadChapter).not.toHaveBeenCalled()

    await chapters.find((button) => button.text() === String(targetChapter))!.trigger('click')
    await flushPromises()
    expect(JSON.parse(localStorage.getItem(cursorKey)!)).toMatchObject(from)

    destination.resolve({ ...passage(targetChapter), book: target.code, bookName: target.name })
    await flushPromises()
    expect(loadChapter).toHaveBeenCalledExactlyOnceWith('WEB', target.code, targetChapter)
    expect(JSON.parse(localStorage.getItem(cursorKey)!)).toMatchObject({
      moduleName: 'WEB', book: target.code, chapter: targetChapter
    })
    expect(app.get('.read h1').text()).toBe(`${target.name} ${targetChapter}`)
    expect(app.find('#reader-book-picker').exists()).toBe(false)
    expect(window.location.hash).toBe(`#/read/WEB/${target.code}/${targetChapter}`)

    window.history.back()
    await vi.waitFor(() => expect(app.get('.read h1').text()).toBe('John 3'))
    expect(window.location.hash).toBe('#/read/WEB/John/3')
  })

  it('returns Back and Forward through screens and chapter changes without extra history entries', async () => {
    const app = await startApp('/read', createWebHashHistory())
    await navigate(app, 'Search')
    await navigate(app, 'Read')
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')
    await useReader().setChapter(2)
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2')
    useReader().selectVerse(2)
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2/2')
    window.history.back()
    await vi.waitFor(() => expect(app.get('.read h1').text()).toBe('Genesis 1'))
    window.history.back()
    await vi.waitFor(() => expect(app.findComponent(SearchScreen).exists()).toBe(true))
    expect(router.currentRoute.value.path).toBe('/search')
    window.history.forward()
    await vi.waitFor(() => expect(app.get('.read h1').text()).toBe('Genesis 1'))
    window.history.forward()
    await vi.waitFor(() => expect(useReader().selectedVerse).toBe(2))
    expect(app.get('.read h1').text()).toBe('Genesis 2')
    expect(window.location.hash).toBe('#/read/WEB/Gen/2/2')
    expect(window.location.pathname).toBe('/')
  })

  it.each(['success', 'failure'] as const)('keeps Search query, scope, mode and pending %s across navigation', async (outcome) => {
    vi.mocked(api.semanticIndexStatus).mockResolvedValue({
      state: 'ready', chunkCount: 1, modules: ['WEB'], model: 'configured-model', updatedAt: 1, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null
    })
    const pending = deferred<Awaited<ReturnType<typeof api.semanticSearch>>>()
    vi.spyOn(api, 'semanticSearch').mockReturnValueOnce(pending.promise)
    const app = await startApp('/search')
    await app.findAll('button.scope').find((button) => button.text() === 'Scripture')!.trigger('click')
    await app.findAll('button.mode')[1].trigger('click')
    await app.get('input.query').setValue('beginning')
    await app.get('input.query').trigger('keydown.enter')
    await navigate(app, 'Read')
    if (outcome === 'success') pending.resolve([
      { kind: 'scripture', module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1, verse: 1, content: '', distance: 0 }
    ])
    else pending.reject(new Error('Search offline'))
    router.back()
    await flushPromises()
    expect((app.get('input.query').element as HTMLInputElement).value).toBe('beginning')
    expect(app.get('button.mode.active').text()).toBe('By meaning')
    expect(api.semanticSearch).toHaveBeenCalledExactlyOnceWith('beginning', ['WEB'], 50, 'scripture')
    if (outcome === 'success') expect(app.get('.result').text()).toContain('Genesis 1:1')
    else {
      expect(app.get('[role="alert"] p').text()).toBe('Search failed: Search offline. Please try again.')
      expect(app.get('[role="alert"] button').text()).toBe('Retry')
      expect(app.text()).not.toContain('No matches')
      expect(app.find('.hint').exists()).toBe(false)
    }
    await navigate(app, 'Library')
    await navigate(app, 'Search')
    expect((app.get('input.query').element as HTMLInputElement).value).toBe('beginning')
    expect(api.semanticSearch).toHaveBeenCalledOnce()
  })

  it('keeps cached Search query and current-source results after a successful Library removal', async () => {
    const web = { ...pathologicalModule, id: 'WEB', name: 'WEB', kind: 'scripture' as const, installed: true }
    const kjv = { ...web, id: 'KJV', name: 'KJV', description: 'King James Bible' }
    const catalog = (modules: ModuleInfo[]) => ({ modules, diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 } })
    vi.mocked(api.catalog).mockResolvedValueOnce(catalog([web, kjv])).mockResolvedValue(catalog([web]))
    vi.spyOn(api, 'uninstall').mockResolvedValue(undefined)
    const search = vi.spyOn(api, 'search').mockResolvedValue([
      { kind: 'scripture', module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1, verse: 1, content: 'Retained beginning' },
      { kind: 'scripture', module: 'KJV', book: 'Gen', bookName: 'Genesis', chapter: 2, verse: 1, content: 'Removed beginning' }
    ])
    const app = await startApp('/search')
    await app.get('input.query').setValue('beginning')
    await app.get('input.query').trigger('keydown.enter')
    await flushPromises()
    expect(app.findAll('.result')).toHaveLength(2)
    await navigate(app, 'Library')
    await useLibrary().uninstall('KJV')
    await navigate(app, 'Search')
    expect((app.get('input.query').element as HTMLInputElement).value).toBe('beginning')
    expect(app.get('.count').text()).toContain('Showing 1 result')
    expect(app.findAll('.result')).toHaveLength(1)
    expect(app.get('.result').text()).toContain('Retained beginning')
    expect(app.text()).not.toContain('Removed beginning')
    expect(search).toHaveBeenCalledOnce()
    await app.get('.result').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1/1')
    router.back()
    await flushPromises()
    expect(app.get('.result').text()).toContain('Retained beginning')
    expect(search).toHaveBeenCalledOnce()
  })

  it('returns to cached general-book search results after opening a book', async () => {
    vi.mocked(api.catalog).mockResolvedValue({
      modules: [{ ...pathologicalModule, id: 'WEB', name: 'WEB', installed: true },
        { ...pathologicalModule, id: 'Ancient', name: 'Ancient', type: 'GENBOOK', kind: 'general-book', collection: 'ancient-writings', installed: true }],
      diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 }
    })
    vi.spyOn(api, 'search').mockResolvedValue([
      { kind: 'general-book', module: 'Ancient', key: 'Entry', title: 'Entry', content: 'Entry content' }
    ])
    const app = await startApp('/search')
    document.body.append(app.element)
    await app.get('input.query').setValue('entry')
    await app.get('input.query').trigger('keydown.enter')
    await flushPromises()
    await app.get('button.result').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('book')
    expect(router.currentRoute.value.params.module).toBe('Ancient')
    expect(router.currentRoute.value.query.entry).toBe('Entry')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(app.element.hasAttribute('inert')).toBe(false)
    router.back()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('search')
    expect(app.get('button.result').text()).toContain('Entry')
    expect(api.search).toHaveBeenCalledOnce()
  })

  it('opens a search hit as a verse URL and preserves completed results on Back', async () => {
    vi.spyOn(api, 'search').mockResolvedValue([
      { kind: 'scripture', module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 2, verse: 3, content: '' }
    ])
    const app = await startApp('/search')
    await app.get('input.query').setValue('beginning')
    await app.get('input.query').trigger('keydown.enter')
    await flushPromises()
    await app.get('.result').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2/3')
    router.back()
    await flushPromises()
    expect(app.get('.result').text()).toContain('Genesis 2:3')
    expect((app.get('input.query').element as HTMLInputElement).value).toBe('beginning')
    expect(api.search).toHaveBeenCalledOnce()
  })

  it.each(['success', 'failure'] as const)('ignores a late passage %s after leaving its route', async (outcome) => {
    const app = await startApp()
    const pending = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
    await router.push('/read/WEB/Gen/2')
    await navigate(app, 'Search')
    if (outcome === 'success') pending.resolve(passage(2))
    else pending.reject(new Error('Offline'))
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/search')
    expect(useReader().chapter).toBe(1)
    expect(app.findComponent(SearchScreen).exists()).toBe(true)
    expect(app.text()).not.toContain('passage link is not available')
  })

  it.each(['success', 'failure'] as const)('keeps a newer passage when an earlier link has a late %s', async (outcome) => {
    const app = await startApp()
    const pending = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
    await router.push('/read/WEB/Gen/2')
    await router.push('/read/WEB/Gen/3/1-3')
    await flushPromises()
    if (outcome === 'success') pending.resolve(passage(2))
    else pending.reject(new Error('Obsolete failure'))
    await flushPromises()
    expect(app.get('.read h1').text()).toBe('Genesis 3')
    expect(useReader().selectedVerses).toEqual([1, 2, 3])
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/3/1-3')
    expect(app.text()).not.toContain('passage link is not available')
    expect(JSON.parse(localStorage.getItem('sword.reader.pos.v2:reader')!).chapter).toBe(3)
  })

  it('keeps the current passage and reports failure when a linked chapter request fails', async () => {
    const app = await startApp()
    vi.mocked(api.chapter).mockRejectedValueOnce(new Error('Offline'))
    await router.push('/read/WEB/Gen/2')
    await flushPromises()
    expectRead(app)
    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/1')
    expect(app.text()).toContain('This passage link is not available in your library.')
    expect(JSON.parse(localStorage.getItem('sword.reader.pos.v2:reader')!).chapter).toBe(1)
  })

  it('discards cached Search state and pending results when accounts change', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.search>>>()
    vi.spyOn(api, 'search').mockReturnValueOnce(pending.promise)
    const app = await startApp('/search')
    await app.get('input.query').setValue('private query')
    await app.get('input.query').trigger('keydown.enter')
    await navigate(app, 'Read')
    useAuth().user = { ...user, id: 'other-reader' }
    await flushPromises()
    pending.resolve([{ kind: 'scripture', module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1, verse: 1, content: '' }])
    await navigate(app, 'Search')
    expect((app.get('input.query').element as HTMLInputElement).value).toBe('')
    expect(app.find('.result').exists()).toBe(false)
  })

  it.each(['success', 'failure'] as const)('discards a pending passage %s when accounts change', async (outcome) => {
    const app = await startApp()
    const pending = deferred<ChapterPayload>()
    vi.mocked(api.chapter).mockReturnValueOnce(pending.promise)
    await router.push('/read/WEB/Gen/2')
    await flushPromises()
    useAuth().user = { ...user, id: 'other-reader' }
    await flushPromises()
    expect(useReader().activeUserId).toBe('other-reader')
    expect(app.get('.read h1').text()).toBe('Genesis 2')
    const currentData = useReader().data

    if (outcome === 'success') pending.resolve(passage(2))
    else pending.reject(new Error('Previous account offline'))
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/read/WEB/Gen/2')
    expect(useReader().activeUserId).toBe('other-reader')
    expect(useReader().data).toBe(currentData)
    expect(app.text()).not.toContain('passage link is not available')
    expect(JSON.parse(localStorage.getItem('sword.reader.pos.v2:other-reader')!).chapter).toBe(2)
  })
})

function expectRead(app: VueWrapper) {
  expect(app.findComponent(ReadScreen).exists()).toBe(true)
  expect(app.get('.read h1').text()).toBe('Genesis 1')
  expect(app.find('.personal-error-page').exists()).toBe(false)
  expect(app.find('.loading-page').exists()).toBe(false)
}

describe('Journal startup synchronization', () => {
  it('shows an imported browser note after a pending startup list settles', async () => {
    const imported: Note = {
      id: 'imported', title: 'Browser journal note', body: 'Imported content', tags: [], refs: [], createdAt: 1, updatedAt: 1
    }
    const staleList = deferred<Note[]>()
    vi.mocked(api.notes).mockReturnValueOnce(staleList.promise).mockResolvedValue([imported])
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [imported], highlights: [] })
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    const importData = vi.spyOn(api, 'importPersonalData').mockResolvedValue({
      notesImported: 1, notesSkipped: 0, highlightsImported: 0, highlightsSkipped: 0
    })
    vi.stubGlobal('confirm', () => true)

    const app = await startApp()
    expect(api.notes).toHaveBeenCalledOnce()
    await navigate(app, 'Settings')
    await app.findAll('button').find((button) => button.text() === `Import into ${user.username}`)!.trigger('click')
    await flushPromises()
    expect(importData).toHaveBeenCalledExactlyOnceWith([imported], [])
    expect(app.text()).toContain('Imported 1 notes and 0 highlights')

    staleList.resolve([])
    await flushPromises()
    await navigate(app, 'Journal')
    expect(app.get('.journal .item-title').text()).toBe(imported.title)
  })
})

const exportNote: Note = {
  id: 'journal-note', title: 'Genesis reflection', body: 'Remember the beginning.',
  tags: ['study'], refs: ['Gen.1.1'], createdAt: 1, updatedAt: 1
}
const exportHighlight: Highlight = { key: 'WEB/Gen/1/2', color: 'yellow' }

function exportRow(app: VueWrapper) {
  const row = app.findAll('.row').find((candidate) => (
    candidate.element.querySelector('.row-title')?.textContent?.trim() === 'Export everything'
  ))
  expect(row).toBeDefined()
  return row!
}

function captureJournalDownloads() {
  const blobs = new Map<string, Blob>()
  const downloads: { filename: string; blob: Blob | undefined }[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => {
    if (!(value instanceof Blob)) throw new Error('Expected a journal file blob')
    const url = `blob:journal-${blobs.size}`
    blobs.set(url, value)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ filename: this.download, blob: blobs.get(this.href) })
  })
  return downloads
}

async function downloadJournal(app: VueWrapper, downloads: ReturnType<typeof captureJournalDownloads>) {
  const button = exportRow(app).get('button')
  expect(button.text()).toBe('Export')
  expect(button.element.disabled).toBe(false)
  await button.trigger('click')
  await flushPromises()

  expect(downloads.map(({ filename }) => filename).sort()).toEqual(['sword-journal.json', 'sword-journal.md'])
  const markdown = downloads.find(({ filename }) => filename === 'sword-journal.md')?.blob
  const json = downloads.find(({ filename }) => filename === 'sword-journal.json')?.blob
  return { markdown: await markdown!.text(), json: JSON.parse(await json!.text()) as unknown }
}

function holdJournalRequest<T, Args extends unknown[]>(request: (...args: Args) => Promise<T>, records: T) {
  const pending = deferred<T>()
  vi.mocked(request).mockReturnValueOnce(pending.promise)
  return () => pending.resolve(records)
}

async function expectJournalExportLoading(app: VueWrapper, downloads: ReturnType<typeof captureJournalDownloads>) {
  const row = exportRow(app)
  expect(row.get('[role="status"]').text()).toContain('Loading your notes and highlights')
  const button = row.get('button')
  expect(button.element.disabled).toBe(true)
  button.element.click()
  await flushPromises()
  expect(downloads).toHaveLength(0)
}

describe('Settings journal export', () => {
  beforeEach(() => {
    vi.spyOn(api, 'deploymentProviders').mockResolvedValue({})
    vi.spyOn(db, 'legacyPersonalData').mockResolvedValue({ notes: [], highlights: [] })
    vi.mocked(api.notes).mockResolvedValue([exportNote])
    vi.mocked(api.highlights).mockResolvedValue([exportHighlight])
  })

  describe.each(['notes', 'highlights'] as const)('when %s are unavailable', (dataset) => {
    function holdDataset() {
      return dataset === 'notes'
        ? holdJournalRequest(api.notes, [exportNote])
        : holdJournalRequest(api.highlights, [exportHighlight])
    }

    async function expectCompleteDownload(app: VueWrapper, downloads: ReturnType<typeof captureJournalDownloads>) {
      const { markdown, json } = await downloadJournal(app, downloads)
      expect(markdown).toContain(`# ${exportNote.title}`)
      expect(markdown).toContain(exportNote.body)
      expect(json).toMatchObject({ notes: [exportNote], highlights: [exportHighlight] })
    }

    it('blocks export until the initial request succeeds', async () => {
      const finish = holdDataset()
      const downloads = captureJournalDownloads()
      const app = await startApp('/settings')

      await expectJournalExportLoading(app, downloads)

      finish()
      await flushPromises()
      await expectCompleteDownload(app, downloads)
    })

    it('offers a retry after failure and exports both datasets after recovery', async () => {
      vi.mocked(api[dataset]).mockRejectedValueOnce(new Error('Journal service offline'))
      const finishRetry = holdDataset()
      const downloads = captureJournalDownloads()
      const app = await startApp('/settings')

      const row = exportRow(app)
      expect(row.get('[role="alert"]').text()).toContain(`${dataset}: Journal service offline`)
      const retry = row.get('button')
      expect(retry.text()).toBe('Retry loading')
      expect(downloads).toHaveLength(0)
      await retry.trigger('click')

      await expectJournalExportLoading(app, downloads)
      expect(api[dataset]).toHaveBeenCalledTimes(2)
      expect(api[dataset === 'notes' ? 'highlights' : 'notes']).toHaveBeenCalledOnce()

      finishRetry()
      await flushPromises()
      expect(app.find('.feature-errors').exists()).toBe(false)
      await expectCompleteDownload(app, downloads)
    })
  })

  it('retains the journal but blocks export when a queued refresh fails', async () => {
    const finishInitial = holdJournalRequest(api.notes, [exportNote])
    vi.mocked(api.notes).mockRejectedValueOnce(new Error('Refresh unavailable'))
    const downloads = captureJournalDownloads()
    const app = await startApp('/settings')

    // Keep #250's successful startup snapshot when the queued refresh fails.
    const refresh = expect(useNotes().load()).rejects.toThrow('Refresh unavailable')
    finishInitial()
    await refresh
    await flushPromises()
    expect(useNotes().list).toEqual([exportNote])
    expect(useNotes().loaded).toBe(true)
    const row = exportRow(app)
    expect(row.get('[role="alert"]').text()).toContain('notes: Refresh unavailable')
    expect(downloads).toHaveLength(0)

    await row.get('button').trigger('click')
    await flushPromises()
    const { json } = await downloadJournal(app, downloads)
    expect(json).toMatchObject({ notes: [exportNote], highlights: [exportHighlight] })
  })

  it('exports a successfully loaded empty journal', async () => {
    vi.mocked(api.notes).mockResolvedValue([])
    vi.mocked(api.highlights).mockResolvedValue([])
    const downloads = captureJournalDownloads()
    const app = await startApp('/settings')

    const { markdown, json } = await downloadJournal(app, downloads)
    expect(markdown).toBe('')
    expect(json).toMatchObject({ notes: [], highlights: [] })
  })

  it('waits for the active account’s responses when the previous account’s requests finish late', async () => {
    const finishOldNotes = holdJournalRequest(api.notes, [exportNote])
    const finishOldHighlights = holdJournalRequest(api.highlights, [exportHighlight])
    const currentNote = { ...exportNote, id: 'current-note', title: 'Current account', body: 'Current account entry.' }
    const currentHighlight = { key: 'WEB/Gen/1/3', color: 'blue' }
    const finishCurrentNotes = holdJournalRequest(api.notes, [currentNote])
    const finishCurrentHighlights = holdJournalRequest(api.highlights, [currentHighlight])
    const downloads = captureJournalDownloads()
    const app = await startApp('/settings')

    useAuth().user = { ...user, id: 'current-reader' }
    await flushPromises()
    expect(api.notes).toHaveBeenCalledTimes(2)
    expect(api.highlights).toHaveBeenCalledTimes(2)
    finishCurrentNotes()
    finishOldNotes()
    finishOldHighlights()
    await flushPromises()
    await expectJournalExportLoading(app, downloads)

    finishCurrentHighlights()
    await flushPromises()
    const { markdown, json } = await downloadJournal(app, downloads)
    expect(markdown).toContain(currentNote.body)
    expect(markdown).not.toContain(exportNote.body)
    expect(json).toMatchObject({ notes: [currentNote], highlights: [currentHighlight] })
  })

  describe('after importing legacy browser data', () => {
    const importedNote = {
      ...exportNote, id: 'imported-note', title: 'Imported reflection', body: 'An entry from this browser.', updatedAt: 2
    }
    const importedHighlight: Highlight = { key: 'WEB/Gen/1/4', color: 'blue' }
    const refreshedNotes = [importedNote, exportNote]
    const refreshedHighlights = [exportHighlight, importedHighlight]
    const importResult = { notesImported: 1, notesSkipped: 0, highlightsImported: 1, highlightsSkipped: 0 }

    beforeEach(() => {
      vi.mocked(db.legacyPersonalData).mockResolvedValue({ notes: [importedNote], highlights: [importedHighlight] })
      vi.stubGlobal('confirm', vi.fn(() => true))
      vi.spyOn(api, 'importPersonalData').mockResolvedValue(importResult)
    })

    afterEach(() => vi.unstubAllGlobals())

    async function startImport(app: VueWrapper) {
      getByRole(app.element as HTMLElement, 'button', { name: `Import into ${user.username}` }).click()
      await flushPromises()
      expect(api.importPersonalData).toHaveBeenCalledExactlyOnceWith([importedNote], [importedHighlight])
    }

    async function expectImportedDownload(app: VueWrapper, downloads: ReturnType<typeof captureJournalDownloads>) {
      const { markdown, json } = await downloadJournal(app, downloads)
      expect(markdown).toContain(exportNote.body)
      expect(markdown).toContain(importedNote.body)
      expect(json).toMatchObject({ notes: refreshedNotes, highlights: refreshedHighlights })
    }

    it('ignores a rejected startup highlights request after an import refresh succeeds', async () => {
      const initialHighlights = deferred<Highlight[]>()
      vi.mocked(api.highlights).mockReturnValueOnce(initialHighlights.promise).mockResolvedValue(refreshedHighlights)
      const app = await startApp('/settings')
      await startImport(app)
      await flushPromises()
      expect(useReader().highlightsLoaded).toBe(true)
      initialHighlights.reject(new Error('Obsolete startup failure'))
      await flushPromises()
      expect(app.text()).not.toContain('Obsolete startup failure')
      expect(app.text()).not.toContain('Highlights unavailable')
      expect(exportRow(app).get('button').text()).toBe('Export')
    })

    it('waits through the import and ignores startup snapshots that predate it', async () => {
      const finishInitialNotes = holdJournalRequest(api.notes, [exportNote])
      const finishInitialHighlights = holdJournalRequest(api.highlights, [exportHighlight])
      const finishRefreshNotes = holdJournalRequest(api.notes, refreshedNotes)
      const finishRefreshHighlights = holdJournalRequest(api.highlights, refreshedHighlights)
      const finishImport = holdJournalRequest(api.importPersonalData, importResult)
      const downloads = captureJournalDownloads()
      const app = await startApp('/settings')

      await startImport(app)
      finishImport()
      await flushPromises()
      expect(api.notes).toHaveBeenCalledTimes(2)
      expect(api.highlights).toHaveBeenCalledTimes(2)

      finishRefreshNotes()
      finishInitialNotes()
      finishInitialHighlights()
      await flushPromises()
      await expectJournalExportLoading(app, downloads)

      finishRefreshHighlights()
      await flushPromises()
      await expectImportedDownload(app, downloads)
    })

    it.each(['notes', 'highlights'] as const)('requires a successful %s refresh before allowing a download', async (dataset) => {
      const downloads = captureJournalDownloads()
      const app = await startApp('/settings')
      expect(exportRow(app).get('button').text()).toBe('Export')

      const finishImport = holdJournalRequest(api.importPersonalData, importResult)
      vi.mocked(api.notes).mockResolvedValue(refreshedNotes)
      vi.mocked(api.highlights).mockResolvedValue(refreshedHighlights)
      vi.mocked(api[dataset]).mockRejectedValueOnce(new Error('Refresh unavailable'))
      const finishRetry = dataset === 'notes'
        ? holdJournalRequest(api.notes, refreshedNotes)
        : holdJournalRequest(api.highlights, refreshedHighlights)

      await startImport(app)
      await expectJournalExportLoading(app, downloads)
      finishImport()
      await flushPromises()

      const row = exportRow(app)
      expect(row.get('[role="alert"]').text()).toContain(`${dataset}: Refresh unavailable`)
      const retry = row.get('button')
      expect(retry.text()).toBe('Retry loading')
      expect(downloads).toHaveLength(0)
      await retry.trigger('click')
      await expectJournalExportLoading(app, downloads)
      expect(api[dataset]).toHaveBeenCalledTimes(3)
      expect(api[dataset === 'notes' ? 'highlights' : 'notes']).toHaveBeenCalledTimes(2)

      finishRetry()
      await flushPromises()
      await expectImportedDownload(app, downloads)
    })

    it('includes a newly saved note and respects a removed highlight when refresh snapshots arrive late', async () => {
      const downloads = captureJournalDownloads()
      const app = await startApp('/settings')
      const finishRefreshNotes = holdJournalRequest(api.notes, refreshedNotes)
      const finishRefreshHighlights = holdJournalRequest(api.highlights, refreshedHighlights)
      const savedNote = { ...exportNote, id: 'new-note', title: 'New note', body: 'Saved during refresh.', updatedAt: 3 }
      vi.spyOn(api, 'createNote').mockResolvedValue(savedNote)
      const updateHighlights = vi.spyOn(api, 'updateHighlights').mockResolvedValue()

      await startImport(app)
      await useNotes().create(savedNote)
      await useReader().toggleHighlightRange([2])
      expect(updateHighlights).toHaveBeenCalledExactlyOnceWith([], [exportHighlight.key])
      await expectJournalExportLoading(app, downloads)

      finishRefreshNotes()
      finishRefreshHighlights()
      await flushPromises()
      const { markdown, json } = await downloadJournal(app, downloads)
      for (const note of [savedNote, ...refreshedNotes]) expect(markdown).toContain(note.body)
      expect(json).toMatchObject({ notes: [savedNote, ...refreshedNotes], highlights: [importedHighlight] })
    })
  })
})

describe('startup failure isolation', () => {
  it.each(['read', 'study'] as const)('keeps %s highlight actions unavailable until saved highlights are known', async (screen) => {
    const pending = deferred<Highlight[]>()
    vi.mocked(api.highlights).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce([{ key: 'WEB/Gen/1/1', color: '#ffcc00' }])
    vi.mocked(api.chapter).mockResolvedValue(passage(1))
    const update = vi.spyOn(api, 'updateHighlights').mockResolvedValue()
    const app = await startApp(`/${screen}`)
    const openMenu = async () => {
      await app.get(screen === 'read' ? 'button.vnum' : '.cverse').trigger('contextmenu', { clientX: 20, clientY: 20 })
      await flushPromises()
      return within(document.querySelector<HTMLElement>('.passage-actions')!)
    }

    let menu = await openMenu()
    let action = menu.getByRole('button', { name: 'Highlights loading…' }) as HTMLButtonElement
    expect(action.disabled).toBe(true)
    expect((menu.getByRole('button', { name: 'Note' }) as HTMLButtonElement).disabled).toBe(false)
    action.click()
    await flushPromises()
    expect(update).not.toHaveBeenCalled()
    if (screen === 'read') {
      const rail = within(app.get('[aria-label^="Actions for"]').element as HTMLElement)
      expect((rail.getByRole('button', { name: 'Highlights loading…' }) as HTMLButtonElement).disabled).toBe(true)
    }

    pending.reject(new Error('Highlights offline'))
    await flushPromises()
    menu = await openMenu()
    action = menu.getByRole('button', { name: 'Highlights unavailable' }) as HTMLButtonElement
    expect(action.disabled).toBe(true)
    action.click()
    expect(update).not.toHaveBeenCalled()

    await app.get('.feature-error button').trigger('click')
    await flushPromises()
    menu = await openMenu()
    action = menu.getByRole('button', { name: 'Unhighlight' }) as HTMLButtonElement
    expect(action.disabled).toBe(false)
    action.click()
    await flushPromises()
    expect(update).toHaveBeenCalledExactlyOnceWith([], ['WEB/Gen/1/1'])

    menu = await openMenu()
    action = menu.getByRole('button', { name: 'Highlight' }) as HTMLButtonElement
    expect(action.disabled).toBe(false)
    action.click()
    await flushPromises()
    expect(update).toHaveBeenLastCalledWith([{ key: 'WEB/Gen/1/1', color: expect.any(String) }], [])
  })

  it('keeps a damaged journal draft warning visible across routed screens', async () => {
    const key = `machaira:note-drafts:${user.id}`
    localStorage.setItem(key, '{broken')
    const app = await startApp()
    expectRead(app)
    expect(app.get('[role="alert"]').text()).toContain('Could not read local drafts')
    await navigate(app, 'Search')
    expect(app.findComponent(SearchScreen).exists()).toBe(true)
    expect(app.get('[role="alert"]').text()).toContain('Could not read local drafts')
    await navigate(app, 'Read')
    expectRead(app)
    expect(app.get('[role="alert"]').text()).toContain('Could not read local drafts')
    expect(localStorage.getItem(key)).toBe('{broken')
  })

  it('renders passage note creation failures without losing the composer input', async () => {
    vi.spyOn(api, 'createNote').mockRejectedValue(new Error('Note creation unavailable'))
    vi.mocked(api.chapter).mockResolvedValue(passage(1))
    const app = await startApp()
    await app.get('button.vnum').trigger('keydown', { key: 'F10', shiftKey: true })
    await flushPromises()
    const note = [...document.querySelectorAll<HTMLButtonElement>('.passage-actions button')]
      .find((button) => button.textContent?.trim() === 'Note')!
    note.click()
    await flushPromises()
    await app.get('[aria-label="Note title"]').setValue('Keep the title')
    await app.get('[aria-label="Note body"]').setValue('Keep the body')
    await app.get('.note-composer').trigger('submit')
    await flushPromises()
    expect(app.get('[role="alert"]').text()).toContain('Note creation unavailable')
    expect(app.get('[aria-label="Note body"]').element).toHaveProperty('value', 'Keep the body')
    expect(app.find('.inline-confirmation').exists()).toBe(false)
  })

  it('flushes drafts on hidden/pagehide and removes lifecycle listeners on unmount', async () => {
    const app = await startApp()
    const notes = useNotes()
    const flush = vi.spyOn(notes, 'flushPending')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(flush).not.toHaveBeenCalled()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pagehide'))
    expect(flush).toHaveBeenCalledTimes(2)
    expect(notes.userId).toBe(user.id)
    app.unmount()
    wrapper = undefined
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pagehide'))
    expect(flush).toHaveBeenCalledTimes(2)
  })

  it('keeps failed pagehide drafts while reconnecting account sync and removes the reconnect listener', async () => {
    const note = { id: 'draft', title: 'Draft', body: 'Original', tags: [], refs: [], createdAt: 1, updatedAt: 1 }
    vi.mocked(api.notes).mockResolvedValueOnce([note])
    vi.spyOn(api, 'updateNote').mockRejectedValue(new Error('Pagehide save interrupted'))
    const preferences = vi.spyOn(api, 'preferences').mockRejectedValueOnce(new Error('Preferences offline'))
      .mockResolvedValue({ preferences: { extraSpacing: true }, updated_at: Date.now() + 1000 })
    const cursor = vi.spyOn(api, 'readingCursor').mockRejectedValueOnce(new Error('Cursor offline'))
      .mockResolvedValue(null)
    const app = await startApp()
    expectRead(app)

    const notes = useNotes()
    notes.save({ body: 'Keep my unsynced edit' })
    window.dispatchEvent(new Event('pagehide'))
    await flushPromises()
    expect(api.updateNote).toHaveBeenCalledWith(note.id, expect.objectContaining({ body: 'Keep my unsynced edit' }), true)
    expect(notes.saveError).toBe('Pagehide save interrupted')

    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(preferences).toHaveBeenCalledTimes(2)
    expect(cursor).toHaveBeenCalledTimes(2)
    expect(useSettings().extraSpacing).toBe(true)
    expect(notes.current?.body).toBe('Keep my unsynced edit')
    expect(readNoteDrafts(user.id)).toContainEqual(expect.objectContaining({ id: note.id, body: 'Keep my unsynced edit' }))
    expectRead(app)

    app.unmount()
    wrapper = undefined
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(preferences).toHaveBeenCalledTimes(2)
    expect(cursor).toHaveBeenCalledTimes(2)
  })

  for (const [label, getMock] of optionalLoads) {
    it(`keeps Read usable when ${label} fails and retries only that feature (${getMock().name})`, async () => {
      const request = getMock()
      request.mockRejectedValueOnce(new Error('Service offline'))
      const app = await startApp()

      expectRead(app)
      expect(app.findAll('.feature-error')).toHaveLength(1)
      expect(app.get('[role="status"]').text()).toContain(`${label} unavailable: Service offline`)
      expect(api.chapter).toHaveBeenCalledOnce()

      await app.get('.feature-error button').trigger('click')
      await flushPromises()

      expectRead(app)
      expect(app.find('.feature-errors').exists()).toBe(false)
      expect(request).toHaveBeenCalledTimes(2)
      expect(api.catalog).toHaveBeenCalledOnce()
      expect(api.books).toHaveBeenCalledOnce()
      expect(api.chapter).toHaveBeenCalledOnce()
      for (const [otherLabel, otherMock] of optionalLoads) {
        if (otherLabel !== label) expect(otherMock()).toHaveBeenCalledOnce()
      }
    })

    it(`opens Read while ${label} is still pending (${getMock().name})`, async () => {
      const pending = deferred<never>()
      getMock().mockReturnValueOnce(pending.promise)
      const app = await startApp()

      expectRead(app)
      pending.reject(new Error('Late failure'))
      await flushPromises()

      expectRead(app)
      expect(app.get('.feature-error').text()).toContain(`${label} unavailable: Late failure`)
    })
  }

  it('shows individual failures without waiting for another optional request to finish', async () => {
    const pending = deferred<never>()
    vi.mocked(api.notes).mockReturnValueOnce(pending.promise)
    vi.mocked(api.highlights).mockRejectedValueOnce(new Error('Highlights offline'))
    vi.mocked(readingPlanDb.get).mockRejectedValueOnce(null)
    const app = await startApp()

    expectRead(app)
    expect(app.findAll('.feature-error')).toHaveLength(2)
    expect(app.text()).toContain('Highlights unavailable: Highlights offline')
    expect(app.text()).toContain('Reading plan unavailable: Could not load this feature.')

    pending.reject(new Error('Notes offline'))
    await flushPromises()
    expect(app.findAll('.feature-error')).toHaveLength(3)
    expectRead(app)
  })

  it('keeps the warning and disables duplicate retries until a failed retry settles', async () => {
    const retry = deferred<never>()
    vi.mocked(api.notes).mockRejectedValueOnce(new Error('Offline')).mockReturnValueOnce(retry.promise)
    const app = await startApp()
    await app.get('.feature-error button').trigger('click')

    expectRead(app)
    expect(app.get('.feature-error button').attributes('disabled')).toBeDefined()
    expect(app.get('.feature-error button').text()).toBe('Retrying…')
    await app.get('.feature-error button').trigger('click')
    expect(api.notes).toHaveBeenCalledTimes(2)

    retry.reject(new Error('Still offline'))
    await flushPromises()
    expect(app.get('.feature-error').text()).toContain('Still offline')
    expect(app.get('.feature-error button').attributes('disabled')).toBeUndefined()
    expectRead(app)
  })

  for (const method of ['catalog', 'corpusPreferences', 'books', 'chapter'] as const) {
    it(`blocks startup and recovers via retry when essential ${method} fails`, async () => {
      vi.mocked(api[method]).mockRejectedValueOnce(new Error('Reader offline'))
      const app = await startApp()

      expect(app.findComponent(ReadScreen).exists()).toBe(false)
      expect(app.get('.personal-error-page').text()).toContain('Reader offline')
      expect(api.notes).not.toHaveBeenCalled()

      await app.get('.personal-error-card button').trigger('click')
      await flushPromises()

      expectRead(app)
      expect(app.find('.feature-errors').exists()).toBe(false)
    })
  }

  it('offers retry for a failed session lookup without loading account data', async () => {
    vi.mocked(api.authStatus).mockRejectedValueOnce(new Error('Session offline'))
    const app = await startApp()

    expect(app.get('.personal-error-page').text()).toContain('Couldn’t load your session')
    expect(app.text()).toContain('Session offline')
    expect(app.findComponent(ReadScreen).exists()).toBe(false)
    expect(api.catalog).not.toHaveBeenCalled()

    await app.get('.personal-error-card button').trigger('click')
    await flushPromises()
    expectRead(app)
  })

  it('preserves the Read empty state when the library has no installed translations', async () => {
    vi.mocked(api.catalog).mockResolvedValueOnce({
      modules: [], diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 }
    })
    vi.mocked(api.notes).mockRejectedValueOnce(new Error('Offline'))
    const app = await startApp()

    expect(app.findComponent(ReadScreen).exists()).toBe(true)
    expect(app.text()).toContain('No translations yet')
    expect(app.text()).toContain('Notes unavailable: Offline')
    expect(app.find('.personal-error-page').exists()).toBe(false)
    expect(api.books).not.toHaveBeenCalled()
  })

  it.each(['success', 'failure'])('discards optional %s after switching accounts', async (outcome) => {
    const old = deferred<Awaited<ReturnType<typeof api.notes>>>()
    vi.mocked(api.notes).mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('Current failure'))
    const app = await startApp()
    useAuth().user = { ...user, id: 'current' }
    await flushPromises()
    expectRead(app)
    expect(app.get('.feature-error').text()).toContain('Current failure')

    if (outcome === 'success') old.resolve([])
    else old.reject(new Error('Obsolete failure'))
    await flushPromises()

    expectRead(app)
    expect(app.findAll('.feature-error')).toHaveLength(1)
    expect(app.get('.feature-error').text()).toContain('Current failure')
    expect(app.text()).not.toContain('Obsolete failure')
  })

  it('does not open Read for an obsolete essential load after sign-out', async () => {
    const old = deferred<Awaited<ReturnType<typeof api.catalog>>>()
    vi.mocked(api.catalog).mockReturnValueOnce(old.promise)
    const app = await startApp()
    expect(app.find('.loading-page').exists()).toBe(true)
    useAuth().user = null
    useAuth().state = 'anonymous'
    old.reject(new Error('Obsolete failure'))
    await flushPromises()

    expect(app.find('.auth-page').exists()).toBe(true)
    expect(app.findComponent(ReadScreen).exists()).toBe(false)
    expect(app.find('.personal-error-page').exists()).toBe(false)
    expect(api.notes).not.toHaveBeenCalled()
  })
})
