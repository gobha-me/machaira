// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import userEvent from '@testing-library/user-event'
import StudyScreen from './StudyScreen.vue'
import { parseVerseMarkup } from '../../../server/src/text'
import { lsvPoetryVerse } from '../../../server/test/fixtures/verse-markup'
import { api, type BookEntry } from '../services/api'
import { useReader } from '../stores/reader'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { useNotes } from '../stores/notes'
import { useUi } from '../stores/ui'
import { pathologicalModule } from '../test/fixtures/moduleInfo'

let wrapper: VueWrapper
beforeEach(() => {
  setActivePinia(createPinia())
  useLibrary().modules = [
    { ...pathologicalModule, name: 'KJV', kind: 'scripture', installed: true },
    { ...pathologicalModule, name: 'Geneva', kind: 'commentary', installed: true }
  ]
  const reader = useReader()
  reader.ready = true
  reader.moduleName = 'KJV'
  reader.book = 'John'
  reader.chapter = 1
  reader.books = [{ code: 'John', name: 'John', chapters: 21, section: 'nt' }]
  reader.data = {
    module: 'KJV', book: 'John', bookName: 'John', chapter: 1,
    verses: [1, 2, 3].map((n) => ({
      n, text: `Verse ${n}`, segments: [{ kind: 'text', text: `Verse ${n}` }],
      notes: [], crossReferences: []
    }))
  }
  vi.spyOn(api, 'compare').mockResolvedValue({
    bookName: 'John', translations: []
  })
  vi.spyOn(api, 'commentary').mockResolvedValue({
    module: 'Geneva', book: 'John', bookName: 'John', chapter: 1, locked: false,
    entries: [{ n: 1, text: 'Only the first verse has a note.', notes: [], segments: [] }, { n: 3, text: '  ', notes: [], segments: [] }]
  })
  vi.spyOn(api, 'connections').mockResolvedValue({ nodes: [], edges: [], warnings: [], semanticState: 'ready' })
  wrapper = mount(StudyScreen, { attachTo: document.body })
})
afterEach(() => {
  wrapper.unmount()
  vi.restoreAllMocks()
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
})
const tab = (id: string) => wrapper.get(`#study-tab-${id}`)
const pick = (n: string, end = false) => wrapper.get(`select[aria-label="${end ? 'Through' : 'From'} verse"]`).setValue(n)
const noteAnchor = () => wrapper.get('.note-box .sub').text()

function mockNoteCreation() {
  let nextId = 0
  return vi.spyOn(api, 'createNote').mockImplementation(async (note) => ({
    id: `note-${++nextId}`, title: '', body: '', tags: [], refs: [], createdAt: 1, updatedAt: 1, ...note
  }))
}

describe('passage navigation', () => {
  it('hides the previous passage and actions until the latest translation loads', async () => {
    const reader = useReader()
    const books = [...reader.books]
    const verse = reader.data!.verses[0]!
    const text = 'Latest translation text'
    const nextPassage = {
      ...reader.data!,
      module: 'BSB',
      verses: [{ ...verse, text, segments: [{ kind: 'text' as const, text }] }]
    }
    let releaseSupersededBooks!: (value: BookEntry[]) => void
    let releaseLatestBooks!: (value: BookEntry[]) => void
    const supersededBooks = new Promise<BookEntry[]>((resolve) => { releaseSupersededBooks = resolve })
    const latestBooks = new Promise<BookEntry[]>((resolve) => { releaseLatestBooks = resolve })
    const discover = vi.spyOn(api, 'books').mockReturnValueOnce(supersededBooks).mockReturnValueOnce(latestBooks)
    const chapter = vi.spyOn(api, 'chapter').mockResolvedValue(nextPassage)

    expect(wrapper.get('[data-passage-context]').text()).toContain('Verse 1')
    await wrapper.get('.cverse').trigger('contextmenu', { clientX: 20, clientY: 20 })
    expect(document.querySelector('[aria-label="Passage actions"]')).not.toBeNull()

    const superseded = reader.setModule('WEB')
    await flushPromises()
    expect(wrapper.get('.verse-picker .sub').text()).toBe('WEB')
    expect(wrapper.get('[role="status"].loading').text()).toBe('Loading passage…')
    expect(wrapper.find('[data-passage-context]').exists()).toBe(false)
    expect(document.querySelector('[aria-label="Passage actions"]')).toBeNull()

    const latest = reader.setModule('BSB')
    releaseSupersededBooks(books)
    await superseded
    await flushPromises()
    expect(discover.mock.calls).toEqual([['WEB'], ['BSB']])
    expect(chapter).not.toHaveBeenCalled()
    expect(wrapper.get('.verse-picker .sub').text()).toBe('BSB')
    expect(wrapper.get('[role="status"].loading').text()).toBe('Loading passage…')
    expect(wrapper.find('[data-passage-context]').exists()).toBe(false)

    releaseLatestBooks(books)
    await latest
    await flushPromises()
    expect(chapter).toHaveBeenCalledExactlyOnceWith('BSB', 'John', 1)
    expect(wrapper.get('.verse-picker .sub').text()).toBe('BSB')
    expect(wrapper.get('[data-passage-context] [data-selection-text]').text()).toBe(text)
    await wrapper.get('.cverse').trigger('contextmenu', { clientX: 20, clientY: 20 })
    expect(document.querySelector('[aria-label="Passage actions"]')).not.toBeNull()
  })
})

describe('focused Study tools', () => {
  it('numbers only highlight colours in the visible Study range', async () => {
    useSettings().theme = 'eink'
    useReader().highlights = { 'KJV/John/1/1': '#fe938a', 'KJV/John/1/2': '#0a0f7a' }
    await flushPromises()
    expect(wrapper.find('.highlight-label').exists()).toBe(false)
    expect((wrapper.get('.cverse').element as HTMLElement).style.getPropertyValue('--highlight-underline')).toBe('solid')

    await pick('2', true)
    expect(wrapper.findAll('.highlight-label').map(label => label.text())).toEqual(['[2]', '[1]'])
  })

  it('marks the focused verse without selecting it or using a tint in E-ink', async () => {
    const settings = useSettings()
    settings.theme = 'eink'
    await flushPromises()
    const first = wrapper.get('[data-verse="1"]')
    expect(first.classes()).toContain('is-focused')
    expect(first.classes()).not.toContain('is-selected')
    expect((first.element as HTMLElement).style.background).toBe('transparent')
    expect(first.get('button').attributes('aria-pressed')).toBe('false')

    await pick('2')
    expect(wrapper.find('[data-verse="1"]').exists()).toBe(false)
    expect(wrapper.get('[data-verse="2"]').classes()).toContain('is-focused')
  })

  it('clamps Compare to available verses after navigation and honors a valid explicit range', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const reader = useReader()
      const chapter = (n: number, verses: number[]) => ({ ...reader.data!, chapter: n, verses: verses.map(v => ({ n: v, text: `Chapter ${n} verse ${v}`, segments: [{ kind: 'text' as const, text: `Verse ${v}` }], notes: [], crossReferences: [] })) })
      reader.data = chapter(1, [1, 2, 3, 4, 5])
      await flushPromises()
      await pick('4')
      await pick('5', true)
      await vi.advanceTimersByTimeAsync(200)
      expect(wrapper.get('h1').text()).toBe('John 1:4–5')
      vi.mocked(api.compare).mockClear()
      vi.spyOn(api, 'chapter').mockResolvedValueOnce(chapter(2, [1, 2, 3, 4]))
      await reader.setChapter(2)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(200)
      expect(api.compare).toHaveBeenCalledExactlyOnceWith('John', 2, 4, 4, ['KJV'])
      expect(wrapper.get('h1').text()).toBe('John 2:4')
      expect(wrapper.get('[aria-label="From verse"]').element).toHaveProperty('value', '4')
      expect(wrapper.find('[data-verse="4"]').exists()).toBe(true)
      vi.mocked(api.compare).mockClear()
      reader.$patch({ chapter: 3, data: chapter(3, [2, 3]), selectedVerse: 2, rangeEnd: 3 })
      await flushPromises()
      await vi.advanceTimersByTimeAsync(200)
      expect(api.compare).toHaveBeenCalledExactlyOnceWith('John', 3, 2, 3, ['KJV'])
      expect(wrapper.get('h1').text()).toBe('John 3:2–3')
    } finally { vi.useRealTimers() }
  })

  it('reseeds an absent focus after a real translation change to sparse verse numbers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const reader = useReader()
      useLibrary().modules.push({ ...pathologicalModule, name: 'WEB', kind: 'scripture', installed: true })
      await pick('3')
      await vi.advanceTimersByTimeAsync(200)
      vi.mocked(api.compare).mockClear()
      const available = reader.data!.verses[1]!
      vi.spyOn(api, 'books').mockResolvedValue(reader.books)
      vi.spyOn(api, 'chapter').mockResolvedValue({ ...reader.data!, module: 'WEB', verses: [available] })
      await reader.setModule('WEB')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(200)
      expect(api.compare).toHaveBeenCalledExactlyOnceWith('John', 1, 2, 2, ['WEB', 'KJV'])
      expect(wrapper.get('h1').text()).toBe('John 1:2')
      expect(wrapper.find('[data-verse="2"]').exists()).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('preserves LSV Psalm 23 poetry lineation in the focused passage', async () => {
    const reader = useReader()
    reader.moduleName = 'LSV'
    reader.book = 'Ps'
    reader.chapter = 23
    reader.data = {
      module: 'LSV', book: 'Ps', bookName: 'Psalms', chapter: 23,
      verses: [{ n: 2, ...parseVerseMarkup(lsvPoetryVerse.markup, 'LSV') }]
    }
    await flushPromises()
    await pick('2')

    const prose = wrapper.get('[data-verse="2"] [data-selection-text]').element.cloneNode(true) as HTMLElement
    const breaks = prose.querySelectorAll('br')
    expect(breaks).toHaveLength(1)
    breaks[0]!.replaceWith('\n')
    expect(prose.textContent).toBe(lsvPoetryVerse.lines.join('\n'))
  })

  it('offers an install action without mistaking a tagged Bible, another dictionary, or catalog-only modules for installed Strong’s lexicons', async () => {
    const library = useLibrary()
    library.modules.push(
      { ...pathologicalModule, name: 'OtherDictionary', kind: 'lexicon', installed: true },
      ...['StrongsGreek', 'StrongsHebrew'].map((name) => ({
        ...pathologicalModule, name, kind: 'lexicon' as const, installed: false
      }))
    )
    library.category = 'commentary'
    library.query = 'unrelated search'
    library.language = 'fr'
    const go = vi.spyOn(useUi(), 'go')
    const lookup = vi.spyOn(api, 'strongs')
    await tab('word-study').trigger('click')
    expect(wrapper.get('.strongs-install').text()).toContain('Install Strong’s Greek and Strong’s Hebrew')
    expect(wrapper.get('#study-panel-word-study').text()).toContain('No Strong’s tags were returned')
    await wrapper.get('.strongs-install button').trigger('click')
    expect(go).toHaveBeenCalledExactlyOnceWith('library')
    expect(library.category).toBe('lexicon')
    expect(library.query).toBe('Strongs')
    expect(library.language).toBe('')
    expect(library.filteredModules.map((module) => module.name)).toEqual(['StrongsGreek', 'StrongsHebrew'])
    expect(lookup).not.toHaveBeenCalled()
  })

  it.each([
    ['G3056', 'StrongsGreek', 'Strong’s Greek', 'StrongsHebrew'],
    ['H7225', 'StrongsHebrew', 'Strong’s Hebrew', 'StrongsGreek']
  ])('requires the matching lexicon for %s and reacts to install/uninstall without remounting', async (key, name, label, other) => {
    const library = useLibrary()
    library.modules.push({ ...pathologicalModule, name: other, kind: 'lexicon', installed: true })
    useReader().data!.verses[0].segments = [{ kind: 'word', text: 'Word', strongs: [key] }]
    await tab('word-study').trigger('click')
    expect(wrapper.get('.strongs-install').text()).toContain(`Install ${label} in the Library`)
    expect(wrapper.get('#study-panel-word-study').text()).not.toContain('Tap a tagged word')
    await wrapper.get('.strongs-install button').trigger('click')
    expect(library.query).toBe(name)
    library.modules.push({ ...pathologicalModule, name, kind: 'lexicon', installed: true })
    await flushPromises()
    expect(wrapper.find('.strongs-install').exists()).toBe(false)
    expect(wrapper.get('#study-panel-word-study').text()).toContain('Tap a tagged word')
    library.modules = library.modules.filter((module) => module.name !== name)
    await flushPromises()
    expect(wrapper.get('.strongs-install').text()).toContain(`Install ${label}`)
    expect(tab('word-study').attributes('aria-selected')).toBe('true')
  })

  it('requires both lexicons for a passage with Greek and Hebrew tags', async () => {
    useReader().data!.verses[0].segments = [{ kind: 'word', text: 'Word', strongs: ['G3056', 'H1697'] }]
    await tab('word-study').trigger('click')
    expect(wrapper.get('.strongs-install').text()).toContain('Install Strong’s Greek and Strong’s Hebrew')
    useLibrary().modules.push({ ...pathologicalModule, name: 'StrongsGreek', kind: 'lexicon', installed: true })
    await flushPromises()
    expect(wrapper.get('.strongs-install').text()).toContain('Install Strong’s Hebrew in the Library')
    expect(wrapper.get('.strongs-install').text()).not.toContain('Strong’s Greek')
  })

  it('keeps the first prose click of a word double-click independent of verse selection', async () => {
    await flushPromises()
    const prose = wrapper.get('[data-selection-text]')
    await prose.trigger('click', { detail: 1 })
    expect(useReader().selectedVerses).toEqual([])
    const range = document.createRange()
    range.selectNodeContents(prose.element)
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await prose.trigger('click', { detail: 2 })
    await prose.trigger('dblclick', { detail: 2 })
    await flushPromises()
    expect(document.querySelector('[aria-label="Selected text actions"]')).not.toBeNull()
    expect(useReader().selectedVerses).toEqual([])
  })

  it('defaults to Compare without mounting unavailable tools, chat, or an open notes card', async () => {
    await flushPromises()
    expect(tab('compare').attributes('aria-selected')).toBe('true')
    expect(wrapper.findAll('[role="tabpanel"]').filter((panel) => panel.isVisible())).toHaveLength(1)
    expect(wrapper.findAll('[data-verse]')).toHaveLength(1)
    expect(wrapper.get('[data-verse]').attributes('data-verse')).toBe('1')
    expect(api.commentary).not.toHaveBeenCalled()
    expect(api.connections).not.toHaveBeenCalled()
    expect(wrapper.find('.commentary-card, .connections-card, .strongs-box, [aria-controls="study-partner"]').exists()).toBe(false)
    expect(wrapper.get('details').attributes('open')).toBeUndefined()
  })

  it('hides translation cards whose selected verses are missing or blank', async () => {
    vi.mocked(api.compare).mockResolvedValueOnce({
      bookName: 'John',
      translations: [null, '   '].map((text, index) => ({
        module: `Missing${index}`, hasStrongs: false, license: '', verses: [{ n: 1, text }]
      }))
    })
    wrapper.unmount()
    wrapper = mount(StudyScreen, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.find('.cp-list, .cp-row').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Missing0')
    expect(wrapper.text()).not.toContain('Missing1')
  })

  it('uses the active translation as the Compare source and keeps an unavailable target visible', async () => {
    wrapper.unmount()
    const reader = useReader()
    reader.moduleName = 'RusSynodal'
    reader.book = 'Ps'
    reader.chapter = 3
    reader.books = [{ code: 'Ps', name: 'Psalms', chapters: 150, section: 'ot' }]
    reader.data = { ...reader.data!, module: 'RusSynodal', book: 'Ps', bookName: 'Psalms', chapter: 3 }
    useLibrary().modules.push({ ...pathologicalModule, name: 'RusSynodal', kind: 'scripture', installed: true })
    useSettings().compareModuleNames = ['KJV']
    vi.mocked(api.compare).mockClear().mockResolvedValueOnce({
      bookName: 'Psalms',
      translations: [
        { module: 'RusSynodal', hasStrongs: false, license: '', status: 'same', verses: [{ n: 1, chapter: 3, text: 'Psalm heading' }] },
        { module: 'KJV', hasStrongs: false, license: '', status: 'unavailable', verses: [] }
      ]
    })
    wrapper = mount(StudyScreen, { attachTo: document.body })
    await flushPromises()

    expect(api.compare).toHaveBeenCalledExactlyOnceWith('Ps', 3, 1, 1, ['RusSynodal', 'KJV'])
    const panel = wrapper.get('#study-panel-compare')
    expect(panel.text()).toContain('Psalm heading')
    const target = panel.get('.cp-row [title="KJV"]')
    expect(target.element.closest('.cp-row')?.textContent).toContain('Not available')
  })

  it('removes unrelated commentary when the selected verse has no note, including whitespace-only entries', async () => {
    await tab('commentary').trigger('click')
    await flushPromises()
    expect(wrapper.get('.commentary-card').text()).toContain('Only the first verse')
    await pick('2')
    expect(wrapper.find('.commentary-card').exists()).toBe(false)
    expect(wrapper.get('#study-panel-commentary').text()).toContain('No notes in Geneva for John 1:2.')
    expect(wrapper.text()).not.toContain('Only the first verse')
    await pick('3')
    expect(wrapper.find('.commentary-card').exists()).toBe(false)
    expect(wrapper.get('#study-panel-commentary').text()).toContain('John 1:3.')
    expect(api.commentary).toHaveBeenCalledTimes(1)
  })

  it('renders only notes inside the inclusive range and handles a reversed end or repeated selection', async () => {
    vi.mocked(api.commentary).mockResolvedValue({
      module: 'Geneva', book: 'John', bookName: 'John', chapter: 1, locked: false,
      entries: [1, 2, 3].map((n) => ({ n, text: `Comment ${n}`, notes: [], segments: [] }))
    })
    await pick('2')
    await pick('3', true)
    await tab('commentary').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.cc-entry').map((entry) => entry.text())).toEqual(['2Comment 2', '3Comment 3'])
    expect(wrapper.text()).not.toContain('Comment 1')
    await pick('1', true)
    expect(useReader().selectedVerses).toEqual([1, 2])
    expect(wrapper.findAll('.cc-entry').map((entry) => entry.text())).toEqual(['1Comment 1', '2Comment 2'])
    await pick('1')
    await pick('1')
    expect(useReader().selectedVerses).toEqual([1])
  })

  it('rejects invalid, fractional, and out-of-chapter picker values without changing the passage', async () => {
    const select = wrapper.get('select[aria-label="From verse"]')
    for (const invalid of ['0', '-1', '1.5', '999', 'NaN', '']) {
      const option = document.createElement('option')
      option.value = invalid
      select.element.append(option)
      await select.setValue(invalid)
      expect(wrapper.get('h1').text()).toBe('John 1:1')
      expect(useReader().selectedVerse).toBeNull()
      option.remove()
    }
  })

  it('uses tab arrow keys, wraparound, Home and End without stepping the passage', async () => {
    const user = userEvent.setup()
    ;(tab('compare').element as HTMLElement).focus()
    await user.keyboard('{ArrowLeft}')
    expect(tab('word-study').attributes('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tab('word-study').element)
    expect(wrapper.find('.strongs-box').exists()).toBe(false)
    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(tab('commentary').attributes('aria-selected')).toBe('true')
    await user.keyboard('{End}')
    expect(tab('word-study').attributes('aria-selected')).toBe('true')
    await user.keyboard('{Home}')
    expect(tab('compare').attributes('aria-selected')).toBe('true')
    expect(wrapper.get('h1').text()).toBe('John 1:1')
    ;(wrapper.get('select').element as HTMLElement).focus()
    await user.keyboard('{ArrowRight}')
    expect(wrapper.get('h1').text()).toBe('John 1:1')
  })

  it('shows recoverable commentary errors without an empty card or old chapter notes', async () => {
    await tab('commentary').trigger('click')
    await flushPromises()
    vi.mocked(api.commentary).mockRejectedValueOnce(new Error('Commentary unavailable'))
    useReader().chapter = 2
    await flushPromises()
    expect(wrapper.find('.commentary-card').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Only the first verse')
    expect(wrapper.get('.cc-error').text()).toContain('Commentary unavailable')
    await wrapper.get('.cc-retry').trigger('click')
    await flushPromises()
    expect(wrapper.find('.cc-error').exists()).toBe(false)
    expect(wrapper.find('.commentary-card').exists()).toBe(true)
  })


  it('discards an old chapter failure after a newer chapter succeeds', async () => {
    let rejectOld!: (cause: Error) => void
    vi.mocked(api.commentary).mockReturnValueOnce(new Promise((_, reject) => { rejectOld = reject }))
    await tab('commentary').trigger('click')
    useReader().chapter = 2
    await flushPromises()
    expect(wrapper.get('.commentary-card').text()).toContain('Only the first verse')
    rejectOld(new Error('obsolete chapter failure'))
    await flushPromises()
    expect(wrapper.find('.cc-error').exists()).toBe(false)
    expect(wrapper.get('.commentary-card').text()).toContain('Only the first verse')
  })

  it('invalidates a pending commentary request when its module is uninstalled', async () => {
    const previous = await api.commentary('Geneva', 'John', 1)
    let resolveOld!: (payload: typeof previous) => void
    vi.mocked(api.commentary).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve }))
    await tab('commentary').trigger('click')
    useLibrary().modules = []
    await flushPromises()
    resolveOld(previous)
    await flushPromises()
    expect(wrapper.text()).toContain('Install a commentary')
    expect(wrapper.text()).not.toContain('Only the first verse')
    expect(wrapper.find('.commentary-card').exists()).toBe(false)
  })

  it('shows missing and locked commentary as compact notices', async () => {
    vi.mocked(api.commentary).mockResolvedValue({
      module: 'Geneva', book: 'John', bookName: 'John', chapter: 1, locked: true, entries: []
    })
    await tab('commentary').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Geneva is locked')
    expect(wrapper.find('.commentary-card').exists()).toBe(false)
    useLibrary().modules = useLibrary().modules.filter((module) => module.kind !== 'commentary')
    await flushPromises()
    expect(wrapper.text()).toContain('Install a commentary')
    expect(wrapper.text()).not.toContain('Geneva is locked')
    expect(wrapper.find('.commentary-card').exists()).toBe(false)
  })

  it('scopes Connections to the focused passage even with no selection and hides empty groups', async () => {
    await tab('connections').trigger('click')
    await flushPromises()
    expect(api.connections).toHaveBeenLastCalledWith([{
      module: 'KJV', book: 'John', chapter: 1, verseStart: 1, verseEnd: 1
    }])
    expect(wrapper.text()).toContain('No connections found')
    expect(wrapper.find('.connections-card, [aria-label="Close connections"]').exists()).toBe(false)
    expect(wrapper.findAll('.connections-panel h3')).toHaveLength(0)
    await pick('2', true)
    await flushPromises()
    expect(api.connections).toHaveBeenLastCalledWith([{
      module: 'KJV', book: 'John', chapter: 1, verseStart: 1, verseEnd: 2
    }])
  })

  it('opens Connections from passage actions without embedded references and reveals notes only on request', async () => {
    await wrapper.get('.cverse').trigger('contextmenu', { clientX: 20, clientY: 20 })
    await flushPromises()
    const connections = document.querySelector<HTMLButtonElement>('[aria-label="Connections"]')!
    expect(connections.disabled).toBe(false)
    connections.click()
    await flushPromises()
    expect(tab('connections').attributes('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tab('connections').element)
    await wrapper.get('.cverse').trigger('contextmenu', { clientX: 20, clientY: 20 })
    await flushPromises()
    const note = [...document.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')]
      .find((button) => button.textContent?.trim() === 'Note')!
    note.click()
    expect(wrapper.get('details').attributes('open')).toBeDefined()
    expect(document.activeElement).toBe(wrapper.get('textarea').element)
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('textarea').element)
  })

  it('keeps input delivered before render after opening Note from a native text selection', async () => {
    const create = mockNoteCreation()
    await flushPromises()
    const range = document.createRange()
    range.selectNodeContents(wrapper.get('[data-selection-text]').element)
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
    const note = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Selected text actions"] button')]
      .find((button) => button.textContent?.trim() === 'Note')!
    note.click()
    const editor = wrapper.get<HTMLTextAreaElement>('textarea').element
    expect(document.activeElement).toBe(editor)
    expect(wrapper.get('details').attributes('open')).toBeDefined()
    expect(editor.value).toBe('> Verse 1\n\n')
    editor.setRangeText('Immediate input', editor.selectionStart, editor.selectionEnd, 'end')
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect(editor.value).toBe('> Verse 1\n\nImmediate input')
    expect(document.activeElement).toBe(editor)
    expect(window.getSelection()!.isCollapsed).toBe(true)
    expect(document.querySelector('[aria-label="Selected text actions"]')).toBeNull()

    await pick('2')
    expect(noteAnchor()).toBe('John 1:1 · KJV')
    await wrapper.get('button.note-save').trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      refs: ['John 1:1 · KJV'], body: '> Verse 1\n\nImmediate input'
    }))
  })

  it('keeps Connections failures actionable without an empty card', async () => {
    vi.mocked(api.connections).mockRejectedValueOnce(new Error('offline'))
    await tab('connections').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not load connections')
    expect(wrapper.find('.connections-card').exists()).toBe(false)
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('No connections found')
  })
})

describe('Study note references', () => {
  it('lists corresponding notes on a cross-chapter verse and does not reuse stale mappings', async () => {
    const reader = useReader()
    const note = { id: 'mapped', title: 'Mapped Psalm note', body: 'Saved', refs: ['Psalms 51:1 · KJV'], tags: [], createdAt: 1, updatedAt: 1 }
    const missing = { ...note, id: 'missing', title: 'No mapping', refs: ['Psalms 50:3 · Missing'] }
    useNotes().list = [note, missing]
    const map = vi.spyOn(api, 'verseMappings').mockResolvedValueOnce([{ module: 'KJV', verses: [{ verse: 3, targets: [{ book: 'Ps', chapter: 51, verseStart: 1, verseEnd: 1 }] }] }]).mockResolvedValue([])
    const chapter = (n: number) => ({ module: 'RusSynodal', book: 'Ps', bookName: 'Psalms', chapter: n, verses: [1, 2, 3].map(n => ({ n, text: `Verse ${n}`, segments: [{ kind: 'text' as const, text: `Verse ${n}` }], notes: [], crossReferences: [] })) })
    reader.$patch({ moduleName: 'RusSynodal', book: 'Ps', chapter: 50, books: [{ code: 'Ps', name: 'Psalms', chapters: 150, section: 'ot' }], data: chapter(50) })
    await flushPromises()
    await pick('3')
    wrapper.get<HTMLElement>('.notes-disclosure summary').element.click()
    expect(wrapper.findAll('.note-list-title').map(row => row.text())).toEqual(['Mapped Psalm note'])
    expect(map).toHaveBeenCalledExactlyOnceWith('RusSynodal', 'Ps', 50, ['KJV', 'Missing'])
    await pick('2')
    expect(wrapper.findAll('.note-list-title')).toHaveLength(0)
    await pick('3')
    expect(wrapper.findAll('.note-list-title')).toHaveLength(1)
    expect(map).toHaveBeenCalledTimes(1)
    reader.$patch({ chapter: 51, data: chapter(51) })
    await flushPromises()
    expect(wrapper.findAll('.note-list-title')).toHaveLength(0)
    expect(useNotes().list[0]!.refs).toEqual(['Psalms 51:1 · KJV'])
  })

  it('ignores a late chapter mapping after navigation and fails closed offline', async () => {
    const reader = useReader()
    const note = { id: 'mapped', title: 'Cross-translation', body: 'Saved', refs: ['John 1:1 · WEB'], tags: [], createdAt: 1, updatedAt: 1 }
    useNotes().list = [note, { ...note, id: 'local', title: 'Current translation', refs: ['John 2:1 · KJV'] }]
    let finish!: (mappings: Awaited<ReturnType<typeof api.verseMappings>>) => void
    const map = vi.spyOn(api, 'verseMappings').mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockRejectedValueOnce(new Error('offline'))
    await flushPromises()
    expect(map).toHaveBeenCalledExactlyOnceWith('KJV', 'John', 1, ['WEB'])
    reader.$patch({ chapter: 2, data: { ...reader.data!, chapter: 2 } })
    await flushPromises()
    await pick('1')
    wrapper.get<HTMLElement>('.notes-disclosure summary').element.click()
    expect(wrapper.findAll('.note-list-title').map(row => row.text())).toEqual(['Current translation'])
    finish([{ module: 'WEB', verses: [{ verse: 1, targets: [{ book: 'John', chapter: 1, verseStart: 1, verseEnd: 1 }] }] }])
    await flushPromises()
    expect(wrapper.findAll('.note-list-title').map(row => row.text())).toEqual(['Current translation'])
    expect(map).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['verse actions', async () => {
      await wrapper.get('.cverse').trigger('contextmenu', { clientX: 20, clientY: 20 })
      const note = [...document.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')]
        .find((button) => button.textContent?.trim() === 'Note')!
      note.click()
    }],
    ['Notes disclosure', () => wrapper.get<HTMLElement>('.notes-disclosure summary').element.click()]
  ] as const)('files a draft from %s under its original verse and uses the new range for the next note', async (_, open) => {
    const create = mockNoteCreation()
    await pick('1')
    await open()
    expect(wrapper.get('details').attributes('open')).toBeDefined()

    const body = wrapper.get('[aria-label="Note body"]')
    const save = wrapper.get('button.note-save')
    await body.setValue('Notes on the first verse')
    await pick('2')
    await pick('3', true)
    expect(wrapper.get('h1').text()).toBe('John 1:2–3')
    expect(noteAnchor()).toBe('John 1:1 · KJV')

    await save.trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      refs: ['John 1:1 · KJV'], body: 'Notes on the first verse'
    }))
    expect(useNotes().current?.refs).toEqual(['John 1:1 · KJV'])
    expect(body.element).toHaveProperty('value', '')
    expect(noteAnchor()).toBe('John 1:2–3 · KJV')

    await body.setValue('Notes on the new range')
    await save.trigger('click')
    await flushPromises()
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({
      refs: ['John 1:2–3 · KJV'], body: 'Notes on the new range'
    }))
    expect(useNotes().current?.refs).toEqual(['John 1:2–3 · KJV'])
  })

  it('reopens an unfinished title and body at the original verse after unmount, and discards explicitly', async () => {
    await pick('1')
    wrapper.get<HTMLElement>('.notes-disclosure summary').element.click()
    await wrapper.get('[aria-label="Note title"]').setValue('Study draft')
    await wrapper.get('[aria-label="Note body"]').setValue('Study reflection')
    wrapper.unmount()
    useReader().selectedVerse = 3
    wrapper = mount(StudyScreen, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.get('.notes-disclosure').attributes('open')).toBeDefined()
    expect(noteAnchor()).toBe('John 1:1 · KJV')
    expect(wrapper.get('[aria-label="Note title"]').element).toHaveProperty('value', 'Study draft')
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', 'Study reflection')
    await wrapper.get('button.note-discard').trigger('click')
    expect(document.activeElement).toBe(wrapper.get('[aria-label="Note body"]').element)
    expect(wrapper.get('[aria-label="Note title"]').element).toHaveProperty('value', '')
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', '')
    expect(noteAnchor()).toBe('John 1:3 · KJV')
    wrapper.unmount()
    wrapper = mount(StudyScreen, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.get('.notes-disclosure').attributes('open')).toBeUndefined()
  })

  it('retries a failed Study save after leaving and remounting on another verse', async () => {
    const create = mockNoteCreation().mockRejectedValueOnce(new Error('offline'))
    await pick('1')
    wrapper.get<HTMLElement>('.notes-disclosure summary').element.click()
    await wrapper.get('[aria-label="Note body"]').setValue('Retry Study')
    await wrapper.get('button.note-save').trigger('click')
    await flushPromises()
    expect(wrapper.get('.note-box [role="alert"]').text()).toContain('offline')
    wrapper.unmount()
    useReader().selectedVerse = 3
    wrapper = mount(StudyScreen, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.get('.notes-disclosure').attributes('open')).toBeDefined()
    expect(noteAnchor()).toBe('John 1:1 · KJV')
    expect(wrapper.get('.note-box [role="alert"]').text()).toContain('offline')
    await wrapper.get('button.note-save').trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Retry Study', refs: ['John 1:1 · KJV'] }))
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', '')
  })

  it('keeps the passage while a draft title remains and releases it when the draft is cleared', async () => {
    await pick('1')
    wrapper.get<HTMLElement>('.notes-disclosure summary').element.click()
    const title = wrapper.get('[aria-label="Note title"]')
    await title.setValue('On the first verse')
    await pick('2')
    expect(noteAnchor()).toBe('John 1:1 · KJV')

    await title.setValue(' ')
    expect(noteAnchor()).toBe('John 1:2 · KJV')
    await wrapper.get('[aria-label="Note body"]').setValue('New draft')
    await pick('3')
    expect(noteAnchor()).toBe('John 1:2 · KJV')
  })
})
