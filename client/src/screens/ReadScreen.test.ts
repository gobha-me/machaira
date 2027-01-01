// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { defineComponent, h, ref } from 'vue'
import { createMemoryHistory, RouterView } from 'vue-router'
import { createAppRouter } from '../router'
import { useSemanticIndex } from '../stores/semanticIndex'
import { within, getByRole, queryByRole, fireEvent } from '@testing-library/dom'
import userEvent from '@testing-library/user-event'
import JournalScreen from './JournalScreen.vue'
import ReadScreen from './ReadScreen.vue'
import StudyScreen from './StudyScreen.vue'
import readScreenSource from './ReadScreen.vue?raw'
import { parseVerseMarkup } from '../../../server/src/text'
import { lsvPoetryVerse } from '../../../server/test/fixtures/verse-markup'
import { useLibrary } from '../stores/library'
import { useReader } from '../stores/reader'
import { useReaderRouting } from '../composables/useReaderRouting'
import { useReadingPlan } from '../stores/readingPlan'
import { useSettings } from '../stores/settings'
import { useTtsProvider } from '../stores/ttsProvider'
import { useUi } from '../stores/ui'
import { useNotes } from '../stores/notes'
import { api, ApiError, type BookEntry, type ChapterPayload } from '../services/api'
import { readingPlanDb } from '../services/db'
import { pathologicalModule } from '../test/fixtures/moduleInfo'

let wrapper: VueWrapper
beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(api, 'connections').mockResolvedValue({
    nodes: [], edges: [], semanticState: 'empty', warnings: []
  })
  const pinia = createPinia()
  setActivePinia(pinia)
  useLibrary().modules = [{ ...pathologicalModule, name: 'KJV', installed: true }]
  const reader = useReader()
  reader.ready = true
  reader.moduleName = 'KJV'
  reader.book = 'John'
  reader.chapter = 1
  reader.books = [{ code: 'John', name: 'John', chapters: 21, section: 'nt' }]
  reader.data = {
    module: 'KJV', book: 'John', bookName: 'John', chapter: 1,
    verses: [
      { n: 1, text: 'In the beginning was the Word, and the Word was with God, and the Word was God.', notes: [], crossReferences: [], segments: [
        { kind: 'text', text: 'In the beginning was the ' },
        { kind: 'word', text: 'Word', strongs: ['G3056'] },
        { kind: 'text', text: ', and the Word was with God, and the Word was God.' }
      ] },
      { n: 2, text: 'The same was in the beginning with God.', notes: [], crossReferences: [], segments: [
        { kind: 'text', text: 'The same was in the beginning with ' },
        { kind: 'word', text: 'God', strongs: ['G2316'] },
        { kind: 'text', text: '.' }
      ] }
    ]
  }
  useSettings().showStrongs = true
  wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [pinia] } })
})
afterEach(() => {
  wrapper.unmount()
  useNotes().resetPersonalData()
  localStorage.clear()
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function firstText(element: Node): Node {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let node: Node | null
  while ((node = walker.nextNode())) if (node.textContent) return node
  throw new Error('Expected Scripture text')
}
async function selectText(start: Node, from: number, end = start, to = start.textContent!.length, event = 'selectionchange') {
  const range = document.createRange()
  range.setStart(start, from)
  range.setEnd(end, to)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  document.dispatchEvent(new Event(event))
  await flushPromises()
}
function textActions() {
  return document.querySelector<HTMLElement>('[aria-label="Selected text actions"]')
}
function textAction(label: string) {
  return [...textActions()!.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!
}

it('applies default and customized typography to the rendered passage', async () => {
  // Vitest does not load component stylesheets by default.
  const stylesheet = document.createElement('style')
  stylesheet.textContent = readScreenSource.match(/<style scoped>([\s\S]*?)<\/style>/)?.[1] ?? ''
  document.head.append(stylesheet)
  try {
    const reading = wrapper.get<HTMLElement>('.reading').element
    const passage = wrapper.get<HTMLElement>('[data-passage-context]').element
    const verses = wrapper.findAll<HTMLElement>('[data-verse]').map((verse) => verse.element)
    expect(verses).toHaveLength(2)
    expect(reading.style.maxWidth).toBe('620px')
    expect(passage.style.fontSize).toMatch(/^calc\(20px\s*\*\s*var\(--vs\)\)$/)
    expect(passage.style.lineHeight).toBe('1.85')
    // Happy DOM omits the normal values for both inline spacing properties.
    expect(passage.style.letterSpacing).toBe('')
    expect(passage.style.wordSpacing).toBe('')
    for (const verse of verses) expect(getComputedStyle(verse).display).not.toBe('block')

    const settings = useSettings()
    settings.setLineHeight(2.2)
    settings.setMaxLineWidth(360)
    settings.setVerseLayout('verse-per-line')
    settings.toggle('extraSpacing')
    await flushPromises()

    expect(reading.style.maxWidth).toBe('360px')
    expect(passage.style.lineHeight).toBe('2.2')
    expect(passage.style.letterSpacing).toBe('0.03em')
    expect(passage.style.wordSpacing).toBe('0.12em')
    for (const verse of verses) expect(getComputedStyle(verse).display).toBe('block')

    settings.setMaxLineWidth(760)
    settings.setVerseLayout('paragraph')
    await flushPromises()
    expect(reading.style.maxWidth).toBe('760px')
    for (const verse of verses) expect(getComputedStyle(verse).display).not.toBe('block')
  } finally {
    stylesheet.remove()
  }
})

describe('translation picker labels', () => {
  it('marks only the active translation as current after a switch', async () => {
    const reader = useReader()
    useLibrary().modules.push({ ...pathologicalModule, name: 'WEB', description: 'World English Bible', installed: true })
    vi.spyOn(api, 'books').mockResolvedValue(reader.books)
    vi.spyOn(api, 'chapter').mockResolvedValue({ ...reader.data!, module: 'WEB' })

    const control = wrapper.get('[aria-controls="reader-translation-picker"]')
    const currentOptions = () => wrapper.findAll('#reader-translation-picker button[aria-current="true"]')
      .map((option) => option.attributes('title')?.split(' — ')[0])
    await control.trigger('click')
    expect(currentOptions()).toEqual(['KJV'])

    await wrapper.get('#reader-translation-picker button[title="WEB — World English Bible"]').trigger('click')
    await flushPromises()
    await control.trigger('click')
    expect(currentOptions()).toEqual(['WEB'])
  })

  it('shows a friendly label with missing metadata and still selects the original module ID', async () => {
    const module = { ...pathologicalModule, name: 'enggnv1599eb', description: '', abbreviation: '', installed: true }
    useLibrary().modules = [module]
    useReader().moduleName = module.name
    await flushPromises()
    const control = wrapper.get('[aria-controls="reader-translation-picker"]')
    expect(control.text()).toContain('Geneva 1599')
    expect(control.attributes('title')).toContain(module.name)
    await control.trigger('click')
    const pick = vi.spyOn(useReader(), 'setModule').mockResolvedValue()
    const option = wrapper.get('#reader-translation-picker .trans-item')
    expect(option.text()).toBe('Geneva 1599')
    await option.trigger('click')
    expect(pick).toHaveBeenCalledExactlyOnceWith(module.name)
  })
})

describe('returning to Read from Search', () => {
  async function mountRoutes() {
    const pinia = getActivePinia()!
    vi.spyOn(useLibrary(), 'load').mockResolvedValue(true)
    vi.spyOn(useSemanticIndex(), 'load').mockResolvedValue()
    vi.spyOn(api, 'search').mockResolvedValue([])
    const router = createAppRouter(createMemoryHistory())
    wrapper.unmount()
    useUi().$dispose()
    await router.push('/read')
    const Root = defineComponent({
      setup() {
        useReaderRouting(ref(true))
        return () => h(RouterView)
      }
    })
    wrapper = mount(Root, { attachTo: document.body, global: { plugins: [pinia, router] } })
    await flushPromises()
    return router
  }

  it('restores the chapter offset after leaving Read for Search', async () => {
    const router = await mountRoutes()
    wrapper.get<HTMLElement>('.body').element.scrollTop = 420
    await router.push({ name: 'search', query: { related: 'Word' } })
    await flushPromises()
    expect(wrapper.get('h1').text()).toBe('Search your library')
    await router.push('/read')
    await flushPromises()
    expect(wrapper.get<HTMLElement>('.body').element.scrollTop).toBe(420)
  })

  it('returns to the same page after visiting Search in paged mode', async () => {
    const stylesheet = document.createElement('style')
    stylesheet.textContent = '.reading { column-gap: 8px; }'
    document.head.append(stylesheet)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) {
      return this.classList.contains('reading') ? 300 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function(this: HTMLElement) {
      return this.classList.contains('reading') ? 916 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
      return new DOMRect(0, 0, this.classList.contains('reading') ? 300 : 0, 700)
    })
    try {
      useSettings().setReadingMode('pages')
      const router = await mountRoutes()
      expect(wrapper.get('.page-navigation [role="status"]').text()).toContain('Page 1 of 3')
      await wrapper.get('button[aria-label="Next page"]').trigger('click')
      expect(wrapper.get('.page-navigation [role="status"]').text()).toContain('Page 2 of 3')
      await router.push('/search')
      await flushPromises()
      await router.push('/read')
      await flushPromises()
      expect(wrapper.get('.page-navigation [role="status"]').text()).toContain('Page 2 of 3')
      expect(wrapper.get<HTMLElement>('.reading').element.scrollLeft).toBe(308)
    } finally {
      stylesheet.remove()
    }
  })

  it('uses a newly opened verse in the same chapter instead of the old offset', async () => {
    const reader = useReader()
    const router = await mountRoutes()
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    vi.spyOn(api, 'chapter').mockResolvedValue({ ...reader.data! })
    wrapper.get<HTMLElement>('.body').element.scrollTop = 420
    await router.push('/search')
    await flushPromises()
    await router.push('/read/KJV/John/1/2')
    await flushPromises()
    expect(reader.selectedVerse).toBe(2)
    expect(wrapper.get<HTMLElement>('.body').element.scrollTop).toBe(0)
    expect(scroll.mock.instances).toContain(wrapper.get('[aria-label="Select verse 2"]').element)
  })

  it('scrolls to a verse opened by clicking a Search result', async () => {
    const reader = useReader()
    useLibrary().modules[0].kind = 'scripture'
    const router = await mountRoutes()
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    const passage = { ...reader.data! }
    let finishChapter!: (data: ChapterPayload) => void
    vi.spyOn(api, 'chapter').mockImplementation(() => new Promise((resolve) => {
      finishChapter = resolve
    }))
    vi.mocked(api.search).mockResolvedValue([{
      kind: 'scripture', module: 'KJV', book: 'John', bookName: 'John',
      chapter: 1, verse: 2, content: 'The same was in the beginning with God.'
    }])
    wrapper.get<HTMLElement>('.body').element.scrollTop = 420
    await router.push('/search')
    await flushPromises()
    await wrapper.get('input.query').setValue('beginning')
    await wrapper.get('input.query').trigger('keydown.enter')
    await flushPromises()
    await wrapper.get('button.result').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('read')
    finishChapter(passage)
    await flushPromises()
    expect(reader.selectedVerse).toBe(2)
    expect(scroll.mock.instances).toContain(wrapper.get('[aria-label="Select verse 2"]').element)
  })

  it('starts at the top when Search changes the loaded chapter', async () => {
    const reader = useReader()
    const router = await mountRoutes()
    wrapper.get<HTMLElement>('.body').element.scrollTop = 420
    await router.push('/search')
    await flushPromises()
    reader.chapter = 2
    reader.data = { ...reader.data!, chapter: 2 }
    await router.push('/read')
    await flushPromises()
    expect(wrapper.get<HTMLElement>('.body').element.scrollTop).toBe(0)
  })
})

describe('chapter navigation', () => {
  beforeEach(() => {
    const reader = useReader()
    reader.books[0].chapters = 2
    const passage = reader.data!
    vi.spyOn(api, 'chapter').mockImplementation(async (_module, _book, chapter) => ({ ...passage, chapter }))
  })

  function chapterTouch(
    type: 'touchstart' | 'touchend' | 'touchcancel',
    x: number,
    y: number,
    target = wrapper.get('[data-selection-text]').element
  ) {
    const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y })
    target.dispatchEvent(new TouchEvent(type, {
      bubbles: true,
      touches: type === 'touchstart' ? [touch] : [],
      changedTouches: [touch]
    }))
  }

  it('places controls above and below the passage and disables the unavailable direction at both ends', async () => {
    const controls = wrapper.findAll('nav[aria-label^="Chapter navigation"]')
    const verse = wrapper.get('[data-selection-text]').element
    expect(controls).toHaveLength(2)
    const [top, bottom] = controls
    expect(top.attributes('aria-label')).toBe('Chapter navigation above passage')
    expect(bottom.attributes('aria-label')).toBe('Chapter navigation below passage')
    expect(top.element.compareDocumentPosition(verse)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(bottom.element.compareDocumentPosition(verse)).toBe(Node.DOCUMENT_POSITION_PRECEDING)

    for (const nav of controls) {
      expect(nav.get('button[aria-label="Previous chapter"]').element).toHaveProperty('disabled', true)
      expect(nav.get('button[aria-label="Next chapter: John 2"]').element).toHaveProperty('disabled', false)
    }
    const scroller = wrapper.get<HTMLElement>('.body').element
    scroller.scrollTop = 400
    await top.get('button[aria-label="Next chapter: John 2"]').trigger('click')
    await flushPromises()
    expect(api.chapter).toHaveBeenNthCalledWith(1, 'KJV', 'John', 2)
    expect(wrapper.get('h1').text()).toBe('John 2')
    expect(scroller.scrollTop).toBe(0)

    for (const nav of controls) {
      expect(nav.get('button[aria-label="Previous chapter: John 1"]').element).toHaveProperty('disabled', false)
      expect(nav.get('button[aria-label="Next chapter"]').element).toHaveProperty('disabled', true)
    }
    await bottom.get('button[aria-label="Previous chapter: John 1"]').trigger('click')
    await flushPromises()
    expect(api.chapter).toHaveBeenNthCalledWith(2, 'KJV', 'John', 1)
    expect(api.chapter).toHaveBeenCalledTimes(2)
    expect(wrapper.get('h1').text()).toBe('John 1')
  })

  it('keeps the reading position on a failed chapter load and lets the reader retry', async () => {
    vi.mocked(api.chapter).mockRejectedValueOnce(new ApiError(503, { error: 'Temporarily unavailable' }))
    const scroller = wrapper.get<HTMLElement>('.body').element
    const next = wrapper.findAll('nav[aria-label^="Chapter navigation"]')[1]
      .get('button[aria-label="Next chapter: John 2"]')
    const verse = wrapper.get('[data-selection-text]').text()
    scroller.scrollTop = 400

    await next.trigger('click')
    await flushPromises()

    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('KJV', 'John', 2)
    expect(wrapper.get('h1').text()).toBe('John 1')
    expect(wrapper.get('[data-selection-text]').text()).toBe(verse)
    expect(scroller.scrollTop).toBe(400)
    expect(next.element).toHaveProperty('disabled', false)

    await next.trigger('click')
    await flushPromises()

    expect(api.chapter).toHaveBeenNthCalledWith(2, 'KJV', 'John', 2)
    expect(wrapper.get('h1').text()).toBe('John 2')
    expect(scroller.scrollTop).toBe(0)
  })

  it('turns left swipes into next chapters and right swipes into previous chapters', async () => {
    chapterTouch('touchstart', 100, 100)
    chapterTouch('touchend', 220, 110)
    await flushPromises()
    expect(api.chapter).not.toHaveBeenCalled()

    chapterTouch('touchstart', 220, 100)
    chapterTouch('touchend', 100, 110)
    await flushPromises()
    expect(api.chapter).toHaveBeenNthCalledWith(1, 'KJV', 'John', 2)
    expect(wrapper.get('h1').text()).toBe('John 2')

    chapterTouch('touchstart', 220, 100)
    chapterTouch('touchend', 100, 110)
    await flushPromises()
    expect(api.chapter).toHaveBeenCalledTimes(1)

    chapterTouch('touchstart', 100, 100)
    chapterTouch('touchend', 220, 110)
    await flushPromises()
    expect(api.chapter).toHaveBeenNthCalledWith(2, 'KJV', 'John', 1)
    expect(api.chapter).toHaveBeenCalledTimes(2)
    expect(wrapper.get('h1').text()).toBe('John 1')
  })

  it.each([
    { gesture: 'a short drag', x: 190, y: 105, cancel: false },
    { gesture: 'a mostly vertical drag', x: 120, y: 280, cancel: false },
    { gesture: 'a cancelled swipe', x: 100, y: 110, cancel: true }
  ])('keeps the current chapter after $gesture', async ({ x, y, cancel }) => {
    chapterTouch('touchstart', 220, 100)
    if (cancel) chapterTouch('touchcancel', x, y)
    chapterTouch('touchend', x, y)
    await flushPromises()
    expect(api.chapter).not.toHaveBeenCalled()
    expect(wrapper.get('h1').text()).toBe('John 1')
  })

  it('keeps the current chapter when a swipe-like drag selects verse text', async () => {
    const text = firstText(wrapper.get('[data-selection-text]').element)
    chapterTouch('touchstart', 220, 100)
    await selectText(text, 0, text, 6)
    expect(window.getSelection()?.toString()).toBe('In the')
    chapterTouch('touchend', 100, 110)
    await flushPromises()
    expect(api.chapter).not.toHaveBeenCalled()
    expect(window.getSelection()?.toString()).toBe('In the')
  })

  it('keeps the selected verse when a verse-number long press ends with horizontal movement', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const number = wrapper.get('button[aria-label="Select verse 1"]')
    const pointer = { pointerType: 'touch', pointerId: 1 }
    await number.trigger('pointerdown', { ...pointer, clientX: 220, clientY: 100 })
    chapterTouch('touchstart', 220, 100, number.element)
    await vi.advanceTimersByTimeAsync(600)
    expect(document.querySelector('.passage-actions')).not.toBeNull()
    const landmark = within(document.body).getByRole('region', { name: 'Passage tools' })
    expect(within(landmark).getByRole('toolbar', { name: 'Passage actions' })).toBe(document.querySelector('.passage-actions'))
    expect(useReader().selectedVerses).toEqual([1])

    await number.trigger('pointermove', { ...pointer, clientX: 100, clientY: 110 })
    await number.trigger('pointerup', { ...pointer, clientX: 100, clientY: 110 })
    chapterTouch('touchend', 100, 110, number.element)
    await flushPromises()

    expect(api.chapter).not.toHaveBeenCalled()
    expect(wrapper.get('h1').text()).toBe('John 1')
    expect(useReader().selectedVerses).toEqual([1])
  })
})

describe('Read Compare', () => {
  it('reconciles a retained high range only after a shorter chapter settles; same-chapter deselection retains focus', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const reader = useReader()
      const chapter = (n: number, verses: number[]) => ({ ...reader.data!, chapter: n, verses: verses.map(verse => ({ n: verse, text: `Verse ${verse}`, segments: [{ kind: 'text' as const, text: `Verse ${verse}` }], notes: [], crossReferences: [] })) })
      reader.data = chapter(1, [29, 30, 31])
      reader.selectedVerse = 29
      reader.rangeEnd = 31
      const compare = vi.spyOn(api, 'compare').mockImplementation(async (_book, chapter, lo) => ({ bookName: 'John', translations: [{ module: 'KJV', hasStrongs: false, license: '', status: 'same', verses: [{ n: lo, chapter, text: `Compared ${chapter}:${lo}` }] }] }))
      await flushPromises()
      await wrapper.get('button.vnum').trigger('contextmenu')
      const menu = document.querySelector<HTMLElement>('[aria-label="Passage actions"]')!
      menu.querySelectorAll('button').forEach(button => { if (button.textContent?.trim() === 'Compare') button.click() })
      await flushPromises()
      expect(compare).toHaveBeenLastCalledWith('John', 1, 29, 31, ['KJV'])
      let finish!: (payload: ChapterPayload) => void
      vi.spyOn(api, 'chapter').mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      const next = reader.setChapter(2)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(200)
      expect(compare).toHaveBeenCalledTimes(1)
      expect(wrapper.text()).not.toContain('Compare · John 2:29')
      finish(chapter(2, [1, 2, 25]))
      await next
      await flushPromises()
      await vi.advanceTimersByTimeAsync(200)
      expect(compare).toHaveBeenLastCalledWith('John', 2, 25, 25, ['KJV'])
      expect(wrapper.get('.word-card-label').text()).toBe('Compare · John 2:25')
      expect(wrapper.text()).toContain('Compared 2:25')
      reader.selectedVerse = 1
      reader.rangeEnd = 2
      await flushPromises()
      await vi.advanceTimersByTimeAsync(200)
      expect(compare).toHaveBeenLastCalledWith('John', 2, 1, 2, ['KJV'])
      const calls = compare.mock.calls.length
      reader.selectedVerse = null
      reader.rangeEnd = null
      await flushPromises()
      await vi.advanceTimersByTimeAsync(200)
      expect(compare).toHaveBeenCalledTimes(calls)
      expect(wrapper.get('.word-card-label').text()).toBe('Compare · John 2:1–2')
    } finally { vi.useRealTimers() }
  })

  it('uses the active translation first and shows the target reference', async () => {
    const reader = useReader()
    reader.book = 'Ps'
    reader.chapter = 51
    reader.books = [{ code: 'Ps', name: 'Psalms', chapters: 150, section: 'ot' }]
    reader.data = { ...reader.data!, book: 'Ps', bookName: 'Psalms', chapter: 51 }
    useLibrary().modules.unshift({ ...pathologicalModule, name: 'RusSynodal', installed: true })
    useSettings().compareModuleNames = ['RusSynodal']
    const compare = vi.spyOn(api, 'compare').mockResolvedValue({
      bookName: 'Psalms',
      translations: [
        { module: 'KJV', hasStrongs: false, license: '', status: 'same', verses: [{ n: 1, chapter: 51, text: 'Source verse' }] },
        {
          module: 'RusSynodal', hasStrongs: false, license: '', status: 'mapped',
          passages: [{ book: 'Ps', chapter: 50, verseStart: 3, verseEnd: 3 }],
          verses: [{ n: 3, chapter: 50, text: 'Corresponding verse' }]
        }
      ]
    })
    await flushPromises()
    await wrapper.get('button.vnum').trigger('contextmenu')
    const menu = document.querySelector<HTMLElement>('[aria-label="Passage actions"]')!
    const action = [...menu.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Compare')!
    action.click()
    await flushPromises()

    expect(compare).toHaveBeenCalledExactlyOnceWith('Ps', 51, 1, 1, ['KJV', 'RusSynodal'])
    const target = wrapper.get('.cp-row [title="RusSynodal"]')
    expect(target.text()).toContain('50:3')
    expect(target.element.closest('.cp-row')?.textContent).toContain('Corresponding verse')
  })
})

describe('responsive translation selector', () => {
  const web = { ...pathologicalModule, name: 'WEB', abbreviation: 'WEB', description: 'World English Bible', installed: true }
  const longName = { ...pathologicalModule, name: 'opaque', abbreviation: '', description: 'New American Standard Bible 1995', installed: true }

  beforeEach(async () => {
    useLibrary().modules = [web, longName]
    useReader().moduleName = web.name
    await flushPromises()
  })

  it('renders both label variants and names the chip independently of its responsive appearance', () => {
    const chip = wrapper.get('[aria-controls="reader-translation-picker"]')
    expect(chip.get('span.chip-code').text()).toBe('WEB')
    expect(chip.get('span.chip-full-name').text()).toBe('World English Bible')
    expect(chip.attributes('aria-label')).toBe('WEB, World English Bible')
    expect(chip.attributes('aria-description')).toBe('Choose translation')
    expect(chip.get('.caret').attributes('aria-hidden')).toBe('true')
  })

  it('shows NASB in the chip when the chosen translation lacks an abbreviation', async () => {
    useReader().moduleName = longName.name
    await flushPromises()
    const chip = wrapper.get('[aria-controls="reader-translation-picker"]')
    expect(chip.get('.chip-code').text()).toBe('NASB')
    expect(chip.get('.chip-full-name').text()).toBe('New American Standard Bible 1995')
    expect(chip.attributes('aria-label')).toBe('NASB, New American Standard Bible 1995')
  })

  it('toggles the controlled list with names matching each code and description, including missing abbreviations', async () => {
    const chip = wrapper.get('[aria-controls="reader-translation-picker"]')
    expect(chip.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('#reader-translation-picker').exists()).toBe(false)
    await chip.trigger('click')
    expect(chip.attributes('aria-expanded')).toBe('true')
    const items = wrapper.findAll('#reader-translation-picker .trans-item')
    expect(items).toHaveLength(2)
    expect(items.map(item => ({
      name: item.attributes('aria-label'),
      code: item.get('.trans-tag').text(),
      fullName: item.get('.trans-name').text()
    }))).toEqual([
      { name: 'WEB, World English Bible', code: 'WEB', fullName: 'World English Bible' },
      { name: 'NASB, New American Standard Bible 1995', code: 'NASB', fullName: 'New American Standard Bible 1995' }
    ])
    await chip.trigger('click')
    expect(chip.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('#reader-translation-picker').exists()).toBe(false)
  })

  it('preserves exactly one DOM text space between list codes and names', async () => {
    await wrapper.get('[aria-controls="reader-translation-picker"]').trigger('click')
    const items = wrapper.findAll('#reader-translation-picker .trans-item')
    expect(items.map(item => ({
      text: item.element.textContent,
      name: item.attributes('aria-label')
    }))).toEqual([
      { text: 'WEB World English Bible', name: 'WEB, World English Bible' },
      { text: 'NASB New American Standard Bible 1995', name: 'NASB, New American Standard Bible 1995' }
    ])
  })

  it('disambiguates both Geneva list codes and accessible names using installed translations', async () => {
    const first = { ...pathologicalModule, name: 'enggnv1599eb', description: '', abbreviation: '', installed: true }
    const second = { ...pathologicalModule, name: 'Geneva1560', description: 'Geneva 1560', abbreviation: '', installed: true }
    useLibrary().modules = [first, second]
    useReader().moduleName = first.name
    await flushPromises()
    const chip = wrapper.get('[aria-controls="reader-translation-picker"]')
    expect(chip.get('.chip-code').text()).toBe('Gen1599')
    expect(chip.attributes('aria-label')).toBe('Gen1599, Geneva 1599')
    await chip.trigger('click')
    const items = wrapper.findAll('#reader-translation-picker .trans-item')
    expect(items).toHaveLength(2)
    expect(items.map(item => ({
      code: item.get('.trans-tag').text(),
      fullName: item.get('.trans-name').text(),
      name: item.attributes('aria-label'),
      text: item.element.textContent
    }))).toEqual([
      { code: 'Gen1599', fullName: 'Geneva 1599', name: 'Gen1599, Geneva 1599', text: 'Gen1599 Geneva 1599' },
      { code: 'Gen1560', fullName: 'Geneva 1560', name: 'Gen1560, Geneva 1560', text: 'Gen1560 Geneva 1560' }
    ])
    useReader().moduleName = second.name
    await flushPromises()
    expect(chip.get('.chip-code').text()).toBe('Gen1560')
    expect(chip.attributes('aria-label')).toBe('Gen1560, Geneva 1560')
  })

  it('switches the two label spans using the phone media query', () => {
    const stylesheet = document.createElement('style')
    stylesheet.textContent = readScreenSource.match(/<style scoped>([\s\S]*?)<\/style>/)?.[1] ?? ''
    document.head.append(stylesheet)
    try {
      const rules = [...stylesheet.sheet!.cssRules]
      const phone = rules.find(rule => rule instanceof CSSMediaRule && rule.conditionText === '(max-width: 479.98px)') as CSSMediaRule | undefined
      expect(phone).toBeDefined()
      const phoneRules = [...phone!.cssRules].filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
      expect(phoneRules.find(rule => rule.selectorText === '.chip-code')?.style.display).toBe('block')
      expect(phoneRules.find(rule => rule.selectorText === '.chip-full-name')?.style.display).toBe('none')
      expect(rules.filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
        .find(rule => rule.selectorText === '.chip-code')?.style.display).toBe('none')
    } finally {
      stylesheet.remove()
    }
  })
})

describe('word and phrase selection actions', () => {
  it('cancels a pending tagged-word lookup for double-click selection, Escape, and navigation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const lookup = vi.spyOn(api, 'strongs').mockRejectedValue(new Error('unavailable'))
    const word = wrapper.get('button.wtap')
    await word.trigger('click', { detail: 1 })
    expect(wrapper.get('.rail-side').classes()).not.toContain('open')
    await selectText(word.element.firstChild!, 0)
    await word.trigger('click', { detail: 2 })
    await vi.advanceTimersByTimeAsync(600)
    expect(lookup).not.toHaveBeenCalled()
    expect(textActions()).not.toBeNull()
    expect(useReader().selectedVerses).toEqual([])
    window.getSelection()!.removeAllRanges()
    await word.trigger('click', { detail: 1 })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await vi.advanceTimersByTimeAsync(600)
    expect(lookup).not.toHaveBeenCalled()
    await word.trigger('click', { detail: 1 })
    useReader().chapter = 2
    await vi.advanceTimersByTimeAsync(600)
    expect(lookup).not.toHaveBeenCalled()
  })

  it('retains single-click tagged-word lookup after the double-click interval, including failures', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const lookup = vi.spyOn(api, 'strongs').mockRejectedValue(new Error('unavailable'))
    await wrapper.get('button.wtap').trigger('click', { detail: 1 })
    await vi.advanceTimersByTimeAsync(500)
    await flushPromises()
    expect(lookup).toHaveBeenCalledExactlyOnceWith('G3056')
    expect(useReader().selectedVerses).toEqual([])
    expect(textActions()!.querySelector('[role="alert"]')!.textContent).toContain('Word lookup failed for G3056')
  })

  it.each([false, true])('double-clicks prose without changing an existing verse selection (Strong’s display: %s)', async (showStrongs) => {
    useSettings().showStrongs = showStrongs
    useReader().selectVerse(2)
    await flushPromises()
    const prose = wrapper.get('[data-selection-text]')
    // The first click precedes native word selection. Testing only detail=2 misses the bug.
    await prose.trigger('click', { detail: 1 })
    expect(useReader().selectedVerses).toEqual([2])
    const word = firstText(prose.element)
    await selectText(word, 7, word, 16)
    await prose.trigger('click', { detail: 2 })
    await prose.trigger('dblclick', { detail: 2 })
    expect(useReader().selectedVerses).toEqual([2])
    expect(textActions()).not.toBeNull()
    expect(window.getSelection()!.toString()).toBe('beginning')
  })

  it('selects and extends through the gutter while leaving plain and Shift prose clicks quiet', async () => {
    const reader = useReader()
    const prose = wrapper.findAll('[data-selection-text]')
    await prose[0].trigger('click', { detail: 1 })
    expect(reader.selectedVerses).toEqual([])
    await wrapper.findAll('.verse')[0].trigger('click', { detail: 1 })
    expect(reader.selectedVerses).toEqual([1])
    const verseOpacities = () => wrapper.findAll('.verse')
      .map((verse) => Number((verse.element as HTMLElement).style.opacity || 1))
    expect(verseOpacities()).toEqual([1, 1])
    const shiftDown = new MouseEvent('mousedown', { shiftKey: true, bubbles: true, cancelable: true })
    prose[1].element.dispatchEvent(shiftDown)
    expect(shiftDown.defaultPrevented).toBe(false)
    await prose[1].trigger('click', { shiftKey: true, detail: 1 })
    expect(reader.selectedVerses).toEqual([1])
    await wrapper.findAll('.verse')[1].trigger('click', { shiftKey: true, detail: 1 })
    expect(reader.selectedVerses).toEqual([1, 2])
    expect(verseOpacities()).toEqual([1, 1])
  })

  it('searches partial text across verses without changing the verse selection or blocking native copy', async () => {
    const related = vi.spyOn(useUi(), 'findRelated').mockImplementation(() => {})
    const verses = wrapper.findAll('[data-selection-text]')
    const first = firstText(verses[0].element)
    const second = firstText(verses[1].element)
    await selectText(first, 7, second, 8)
    expect(textActions()!.textContent).toContain('Find related')
    await wrapper.findAll('.verse')[1].trigger('click')
    expect(useReader().selectedVerses).toEqual([])
    const nativeMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    verses[0].element.dispatchEvent(nativeMenu)
    expect(nativeMenu.defaultPrevented).toBe(false)
    const copy = new Event('copy', { bubbles: true, cancelable: true })
    document.dispatchEvent(copy)
    expect(copy.defaultPrevented).toBe(false)
    expect(window.getSelection()!.isCollapsed).toBe(false)
    textAction('Find related').click()
    expect(related).toHaveBeenCalledExactlyOnceWith('beginning was the Word, and the Word was with God, and the Word was God. The same')
  })

  it('resolves selected Strong’s tags even when word display is off, and shows lookup failures', async () => {
    useSettings().showStrongs = false
    await flushPromises()
    const lookup = vi.spyOn(api, 'strongs').mockRejectedValue(new Error('unavailable'))
    const word = wrapper.get('[data-strongs="G3056"]').element
    await selectText(word.firstChild!, 0)
    textAction('Word study').click()
    await flushPromises()
    expect(lookup).toHaveBeenCalledExactlyOnceWith('G3056')
    expect(textActions()!.querySelector('[role="alert"]')!.textContent).toContain('Word lookup failed for G3056')
  })

  it('offers a choice for multiple tagged words and explains a selection without tags', async () => {
    const verses = wrapper.findAll('[data-selection-text]')
    await selectText(firstText(verses[0].element), 0, wrapper.get('[data-strongs="G2316"]').element.firstChild!, 3)
    textAction('Word study').click()
    await flushPromises()
    expect(textActions()!.textContent).toContain('G3056')
    expect(textActions()!.textContent).toContain('G2316')
    const lookup = vi.spyOn(api, 'strongs').mockRejectedValue(new Error('missing'))
    ;[...textActions()!.querySelectorAll('button')].find((button) => button.textContent?.includes('G2316'))!.click()
    await flushPromises()
    expect(lookup).toHaveBeenCalledExactlyOnceWith('G2316')
    const first = firstText(verses[0].element)
    await selectText(first, 0, first, 6)
    textAction('Word study').click()
    await flushPromises()
    expect(textActions()!.querySelector('[role="status"]')!.textContent).toContain('No Strong’s tags')
    expect(lookup).toHaveBeenCalledOnce()
  })

  it('ignores empty/whitespace selections and dismisses on Escape without immediately reopening', async () => {
    const first = firstText(wrapper.get('[data-selection-text]').element)
    await selectText(first, 2, first, 3)
    expect(textActions()).toBeNull()
    await selectText(first, 0, first, 0)
    expect(textActions()).toBeNull()
    await selectText(first, 0, first, 6)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }))
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
    expect(textActions()).toBeNull()
    expect(window.getSelection()!.toString()).toBe('In the')
  })

  it('invalidates an open selection on navigation, including reused DOM and late selection events', async () => {
    const first = firstText(wrapper.get('[data-selection-text]').element)
    await selectText(first, 0, first, 6)
    const staleAction = textAction('Note')
    useReader().chapter = 2
    await flushPromises()
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
    expect(textActions()).toBeNull()
    staleAction.click()
    expect(wrapper.find('[aria-label="Note body"]').exists()).toBe(false)
  })

  it('pins a range note and its quoted text to the original reference after navigation', async () => {
    const create = vi.spyOn(api, 'createNote').mockResolvedValue({
      id: 'range-note', title: 'John 1:1–2 · KJV', body: 'note', refs: ['John 1:1–2 · KJV'], tags: [], createdAt: 1, updatedAt: 1
    })
    const verses = wrapper.findAll('[data-selection-text]')
    await selectText(firstText(verses[0].element), 7, firstText(verses[1].element), 8)
    textAction('Note').click()
    await flushPromises()
    expect(wrapper.get('.note-anchor').text()).toBe('John 1:1–2 · KJV')
    expect((wrapper.get('[aria-label="Note body"]').element as HTMLTextAreaElement).value).toContain('> beginning was the Word')
    useReader().chapter = 2
    await flushPromises()
    await wrapper.get('button.note-save').trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ refs: ['John 1:1–2 · KJV'] }))
  })

  it('keeps the range snapshot when keyboard focus collapses native selection on an action', async () => {
    const user = userEvent.setup()
    const first = firstText(wrapper.get('[data-selection-text]').element)
    await selectText(first, 7, first, 16)
    textAction('Note').focus()
    window.getSelection()!.removeAllRanges()
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
    expect(textActions()).not.toBeNull()
    await user.keyboard('{Enter}')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[aria-label="Note body"]').element)
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', '> beginning\n\n')
    expect(wrapper.get('.note-anchor').text()).toBe('John 1:1 · KJV')
  })

  it('lets native touch long-press select text without opening the passage menu or suppressing its context menu', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const prose = wrapper.get('[data-selection-text]')
    await prose.trigger('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 40, clientY: 60 })
    await vi.advanceTimersByTimeAsync(600)
    const nativeMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    prose.element.dispatchEvent(nativeMenu)
    expect(nativeMenu.defaultPrevented).toBe(false)
    expect(document.querySelector('.passage-actions')).toBeNull()
    const first = firstText(prose.element)
    await selectText(first, 0, first, 6)
    await prose.trigger('pointerup', { pointerType: 'touch', pointerId: 1 })
    expect(textActions()).not.toBeNull()
    expect(useReader().selectedVerses).toEqual([])
    wrapper.unmount()
    expect(textActions()).toBeNull()
  })
})

describe('reader keyboard accessibility', () => {
  it('selects, extends, and clears verses from native buttons without nesting word controls', async () => {
    const user = userEvent.setup()
    const reader = useReader()
    const numbers = wrapper.findAll('button.vnum')
    expect(numbers[0].attributes('aria-label')).toBe('Select verse 1')
    expect(numbers.map((button) => button.attributes('aria-pressed'))).toEqual(['false', 'false'])
    ;(numbers[0].element as HTMLElement).focus()
    await user.keyboard('{Enter}')
    expect(reader.selectedVerses).toEqual([1])
    await user.keyboard(' ')
    expect(reader.selectedVerses).toEqual([])
    await user.keyboard('{Enter}')
    ;(numbers[1].element as HTMLElement).focus()
    await user.keyboard('{Shift>}{Enter}{/Shift}')
    expect(reader.selectedVerses).toEqual([1, 2])
    expect(numbers.map((button) => button.attributes('aria-pressed'))).toEqual(['true', 'true'])
    await user.keyboard('{Escape}')
    expect(reader.selectedVerses).toEqual([])
    expect(wrapper.find('.verse button button').exists()).toBe(false)
    await user.tab()
    expect(document.activeElement).toBe(wrapper.findAll('button.wtap')[1].element)
  })

  it('opens connections on verse selection and exposes its menu action even without embedded references', async () => {
    const user = userEvent.setup()
    const number = wrapper.get('button.vnum').element as HTMLElement
    number.focus()
    await user.keyboard('{Enter}')
    await flushPromises()
    expect(wrapper.get('.rail-side').classes()).toContain('open')
    expect(wrapper.get('.connections-card').text()).toContain('Connections')
    expect(document.activeElement).toBe(number)
    expect(api.connections).toHaveBeenCalledWith([{
      module: 'KJV', book: 'John', chapter: 1, verseStart: 1, verseEnd: 1
    }])
    await user.keyboard('{Shift>}{F10}{/Shift}')
    await user.tab()
    await user.tab()
    await user.tab()
    expect(document.activeElement?.textContent?.trim()).toBe('Connections')
    expect((document.activeElement as HTMLButtonElement).disabled).toBe(false)
    await user.keyboard('{Enter}')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('.connections-card h2').element)
    await user.tab()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Close connections')
    await user.keyboard(' ')
    await flushPromises()
    expect(wrapper.find('.connections-card').exists()).toBe(false)
    expect(document.activeElement).toBe(number)
  })

  it.each(['{Shift>}{F10}{/Shift}', '{ContextMenu}'])('opens passage actions with %s and restores focus on Escape', async (key) => {
    const user = userEvent.setup()
    const number = wrapper.get('button.vnum').element as HTMLElement
    number.focus()
    await user.keyboard('{F10}')
    expect(document.querySelector('[role="toolbar"]')).toBeNull()
    await user.keyboard(key)
    await flushPromises()
    expect(useReader().selectedVerses).toEqual([1])
    const toolbar = document.querySelector('[role="toolbar"]')!
    expect(toolbar.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.textContent?.trim()).toBe('Word study')
    await user.keyboard('{Escape}')
    expect(document.querySelector('[role="toolbar"]')).toBeNull()
    expect(document.activeElement).toBe(number)
  })

  it('returns focus to the selected verse when Escape closes the connections rail', async () => {
    const user = userEvent.setup()
    const number = wrapper.get('button.vnum').element as HTMLElement
    number.focus()
    await user.keyboard('{Enter}')
    await flushPromises()
    ;(wrapper.get('.connections-card h2').element as HTMLElement).focus()
    await user.keyboard('{Escape}')
    await flushPromises()
    expect(wrapper.get('.rail-side').classes()).not.toContain('open')
    expect(wrapper.find('.connections-card').exists()).toBe(false)
    expect(useReader().selectedVerses).toEqual([1])
    expect(document.activeElement).toBe(number)
  })

  it.each(['{Enter}', ' '])('looks up a word with %s and announces a failed lookup without changing verse selection', async (key) => {
    const user = userEvent.setup()
    const lookup = vi.spyOn(api, 'strongs').mockRejectedValueOnce(new Error('Lexicon unavailable'))
    useReader().selectVerse(2)
    const word = wrapper.get('button.wtap')
    expect(word.attributes('aria-label')).toBe('Study Word (G3056)')
    ;(word.element as HTMLElement).focus()
    await user.keyboard(key)
    await flushPromises()
    expect(lookup).toHaveBeenCalledExactlyOnceWith('G3056')
    expect(useReader().selectedVerses).toEqual([2])
    expect(textActions()!.querySelector('[role="alert"]')!.textContent).toContain('Word lookup failed for G3056.')
    expect(wrapper.find('.strongs-card').exists()).toBe(false)
  })

  it('retains keyboard verse selection when word study is hidden, and announces chapter errors', async () => {
    const user = userEvent.setup()
    useSettings().showStrongs = false
    await flushPromises()
    expect(wrapper.find('button.wtap').exists()).toBe(false)
    const number = wrapper.get('button.vnum').element as HTMLElement
    number.focus()
    await user.keyboard(' ')
    expect(useReader().selectedVerses).toEqual([1])
    useReader().error = 'Chapter unavailable'
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Chapter unavailable')
    expect(wrapper.find('button.vnum').exists()).toBe(false)
  })
})

describe('verse selection actions in Passage tools', () => {
  function passageTools() {
    return within(wrapper.get('aside[aria-label="Passage tools"]').element as HTMLElement)
  }

  async function selectRange() {
    await wrapper.get('[aria-label="Select verse 1"]').trigger('click')
    await wrapper.get('[aria-label="Select verse 2"]').trigger('click', { shiftKey: true })
    return within(passageTools().getByRole('group', { name: 'Actions for John 1:1–2' }))
  }

  it('saves a note from the selected verse and displays its text and reference in Journal', async () => {
    const reference = 'John 1:2 · KJV'
    const body = 'A note from the reader'
    const create = vi.spyOn(api, 'createNote').mockImplementation(async (seed) => ({
      id: 'verse-note', title: '', body: '', tags: [], refs: [], createdAt: 1, updatedAt: 1, ...seed
    }))
    vi.spyOn(api, 'books').mockResolvedValue(useReader().books)
    const go = vi.spyOn(useUi(), 'go')
    const rail = wrapper.get('aside[aria-label="Passage tools"]')
    expect(passageTools().queryByRole('group', { name: /^Actions for / })).toBeNull()

    await wrapper.get('[aria-label="Select verse 2"]').trigger('click')
    await flushPromises()
    expect(rail.classes()).toContain('open')
    const actions = within(passageTools().getByRole('group', { name: 'Actions for John 1:2' }))
    actions.getByRole('button', { name: 'Note' }).click()
    await flushPromises()
    expect(wrapper.get('.note-anchor').text()).toBe(reference)
    await wrapper.get('[aria-label="Note body"]').setValue(body)
    await wrapper.get('.note-composer').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledExactlyOnceWith({ title: reference, body, tags: [], refs: [reference] })
    const confirmation = within(wrapper.get('.inline-confirmation').element as HTMLElement)
    confirmation.getByRole('link', { name: 'Open in Journal' }).click()
    expect(go).toHaveBeenCalledExactlyOnceWith('journal')

    const journal = mount(JournalScreen, { global: { plugins: [getActivePinia()!] } })
    try {
      await flushPromises()
      expect(journal.get('button.item[aria-pressed="true"]').text()).toContain(reference)
      expect(journal.get('[aria-label="Note Markdown"]').element).toHaveProperty('value', body)
      expect(journal.get('.refchip').text()).toContain(reference)
    } finally {
      journal.unmount()
    }
  })

  it('removes the Note action when the keyboard clears a selection and offers it for the next verse', async () => {
    const user = userEvent.setup()
    const rail = passageTools()
    const first = wrapper.get<HTMLButtonElement>('[aria-label="Select verse 1"]').element
    first.focus()
    await user.keyboard('{Enter}')
    const firstActions = within(rail.getByRole('group', { name: 'Actions for John 1:1' }))
    expect(firstActions.getByRole('button', { name: 'Note' })).toBeDefined()

    await user.keyboard(' ')
    expect(rail.queryByRole('group', { name: /^Actions for / })).toBeNull()

    const second = wrapper.get<HTMLButtonElement>('[aria-label="Select verse 2"]').element
    second.focus()
    await user.keyboard('{Enter}')
    const secondActions = within(rail.getByRole('group', { name: 'Actions for John 1:2' }))
    secondActions.getByRole('button', { name: 'Note' }).focus()
    await user.keyboard('{Enter}')
    expect(wrapper.get('.note-anchor').text()).toBe('John 1:2 · KJV')
    expect(document.activeElement).toBe(wrapper.get('[aria-label="Note body"]').element)
  })

  it('retries a failed range note against the original verses after the selection changes', async () => {
    const reference = 'John 1:1–2 · KJV'
    const body = 'Notes on the opening verses'
    const create = vi.spyOn(api, 'createNote')
      .mockRejectedValueOnce(new Error('Note service unavailable'))
      .mockImplementationOnce(async (seed) => ({
        id: 'range-note', title: '', body: '', tags: [], refs: [], createdAt: 1, updatedAt: 1, ...seed
      }))

    await wrapper.get('[aria-label="Select verse 2"]').trigger('click')
    await wrapper.get('[aria-label="Select verse 1"]').trigger('click', { shiftKey: true })
    const actions = within(passageTools().getByRole('group', { name: 'Actions for John 1:1–2' }))
    actions.getByRole('button', { name: 'Note' }).click()
    await flushPromises()
    expect(wrapper.get('.note-anchor').text()).toBe(reference)
    await wrapper.get('[aria-label="Note body"]').setValue(body)
    await wrapper.get('.note-composer').trigger('submit')
    await flushPromises()

    const payload = { title: reference, body, tags: [], refs: [reference] }
    expect(create).toHaveBeenCalledExactlyOnceWith(payload)
    expect(wrapper.get('.note-composer [role="alert"]').text()).toContain('Note service unavailable')
    expect(wrapper.find('.inline-confirmation').exists()).toBe(false)
    expect(useNotes().list).toHaveLength(0)

    await wrapper.get('[aria-label="Select verse 1"]').trigger('click')
    expect(passageTools().getByRole('group', { name: 'Actions for John 1:1' })).toBeDefined()
    expect(wrapper.get('.note-anchor').text()).toBe(reference)
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', body)
    expect(wrapper.get('button.note-save').attributes('disabled')).toBeUndefined()
    await wrapper.get('.note-composer').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenLastCalledWith(payload)
    expect(useNotes().list).toMatchObject([{ id: 'range-note', body, refs: [reference] }])
    expect(wrapper.get('.inline-confirmation').text()).toContain(reference)
    expect(wrapper.find('.note-composer').exists()).toBe(false)
  })

  it('highlights and unhighlights both verses in a selected range from the rail', async () => {
    vi.spyOn(api, 'highlights').mockResolvedValue([])
    await useReader().loadHighlights()
    const update = vi.spyOn(api, 'updateHighlights').mockResolvedValue()
    const actions = await selectRange()

    actions.getByRole('button', { name: 'Highlight' }).click()
    await flushPromises()
    expect(update).toHaveBeenNthCalledWith(1, [
      { key: 'KJV/John/1/1', color: expect.any(String) },
      { key: 'KJV/John/1/2', color: expect.any(String) }
    ], [])

    actions.getByRole('button', { name: 'Unhighlight' }).click()
    await flushPromises()
    expect(update).toHaveBeenNthCalledWith(2, [], ['KJV/John/1/1', 'KJV/John/1/2'])
    expect(actions.queryByRole('button', { name: 'Highlight' })).not.toBeNull()
  })

  it('returns the tools rail to the top and compares the full selected range', async () => {
    useLibrary().modules.push({ ...pathologicalModule, name: 'WEB', installed: true })
    const compare = vi.spyOn(api, 'compare').mockResolvedValue({
      bookName: 'John',
      translations: [{
        module: 'WEB', hasStrongs: false, license: '',
        verses: [{ n: 1, text: 'First comparison verse' }, { n: 2, text: 'Second comparison verse' }]
      }]
    })
    const actions = await selectRange()
    const cards = wrapper.get<HTMLElement>('.rail-cards').element
    cards.scrollTop = 160
    expect(cards.scrollTop).toBe(160)

    expect(compare).not.toHaveBeenCalled()
    actions.getByRole('button', { name: 'Compare' }).click()
    await flushPromises()

    expect(cards.scrollTop).toBe(0)
    expect(compare).toHaveBeenCalledExactlyOnceWith('John', 1, 1, 2, ['KJV', 'WEB'])
    const rail = passageTools()
    expect(rail.getByText('Compare · John 1:1–2')).toBeDefined()
    expect(rail.getByText('First comparison verse')).toBeDefined()
    expect(rail.getByText('Second comparison verse')).toBeDefined()
  })
})

describe('read-aloud listening bar', () => {
  function passageWithText(module: string, book: BookEntry, chapter: number, text: string): ChapterPayload {
    return {
      module, book: book.code, bookName: book.name, chapter,
      verses: [{ n: 1, text, notes: [], crossReferences: [], segments: [{ kind: 'text', text }] }]
    }
  }

  function observeVerseBackgrounds() {
    // happy-dom drops color-mix values; observe the style assigned by Vue.
    const backgrounds = wrapper.findAll('.verse').map((verse) =>
      vi.spyOn((verse.element as HTMLElement).style, 'setProperty'))
    return (index: number) =>
      backgrounds[index]!.mock.calls.filter(([name]) => name === 'background').at(-1)?.[1] ?? ''
  }

  describe('browser follow-along', () => {
    class BrowserUtterance {
      onstart: (() => void) | null = null
      onend: (() => void) | null = null
      onboundary: ((event: { name: string; charIndex: number; charLength?: number }) => void) | null = null

      constructor(readonly text: string) {}
    }

    class BrowserHighlight {
      constructor(readonly range: Range) {}
    }

    async function startBrowserSpeech() {
      const utterances: BrowserUtterance[] = []
      const highlights = new Map<string, BrowserHighlight>()
      vi.stubGlobal('SpeechSynthesisUtterance', BrowserUtterance)
      vi.stubGlobal('speechSynthesis', {
        paused: false,
        cancel: vi.fn(),
        speak(utterance: BrowserUtterance) {
          utterances.push(utterance)
          utterance.onstart?.()
        }
      })
      vi.stubGlobal('CSS', { highlights })
      vi.stubGlobal('Highlight', BrowserHighlight)

      // Speech capabilities are detected when the reader mounts.
      wrapper.unmount()
      const pinia = getActivePinia()!
      useTtsProvider().config = { order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4 }
      useSettings().followAlong = true
      wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [pinia] } })
      const assignedBackground = observeVerseBackgrounds()
      await wrapper.get('button.listen').trigger('click')
      return { utterances, highlights, assignedBackground }
    }

    it('highlights the reported occurrence in the rendered verse and clears it when playback closes', async () => {
      const verse = useReader().data!.verses[0]!
      verse.segments.splice(1, 0, { kind: 'note', label: 'Word', text: 'A footnote' })
      const { utterances, highlights } = await startBrowserSpeech()
      const utterance = utterances[0]!
      const firstWord = utterance.text.indexOf('Word')
      const secondWord = utterance.text.indexOf('Word', firstWord + 'Word'.length)

      utterance.onboundary!({ name: 'sentence', charIndex: 0, charLength: 2 })
      await flushPromises()
      expect(highlights.size).toBe(0)

      utterance.onboundary!({ name: 'word', charIndex: firstWord, charLength: 4 })
      await flushPromises()
      const firstRange = highlights.get('read-aloud-word')?.range
      const taggedWord = wrapper.get('button.wtap').element
      expect(firstRange?.startContainer).toBe(taggedWord.firstChild)
      expect(firstRange?.toString()).toBe('Word')

      utterance.onboundary!({ name: 'word', charIndex: secondWord })
      await flushPromises()
      const secondRange = highlights.get('read-aloud-word')?.range
      const followingText = taggedWord.nextElementSibling!.firstChild!
      expect(secondRange?.startContainer).toBe(followingText)
      expect(secondRange?.startOffset).toBe(followingText.textContent!.indexOf('Word'))
      expect(secondRange?.toString()).toBe('Word')

      await wrapper.get('[aria-label="Close read-aloud"]').trigger('click')
      expect(highlights.size).toBe(0)
    })

    it('follows the active verse and completes playback when the browser emits no boundaries', async () => {
      const { utterances, highlights, assignedBackground } = await startBrowserSpeech()
      expect(assignedBackground(0)).toContain('color-mix')
      expect(assignedBackground(1)).not.toContain('color-mix')
      expect(highlights.size).toBe(0)

      utterances[0]!.onend!()
      await flushPromises()
      expect(assignedBackground(0)).not.toContain('color-mix')
      expect(assignedBackground(1)).toContain('color-mix')
      expect(highlights.size).toBe(0)

      utterances[1]!.onend!()
      await flushPromises()
      expect(wrapper.get('.listen-sub').text()).toBe('Chapter complete')
      expect(highlights.size).toBe(0)
    })
  })

  class ListeningAudio {
    src = ''
    onended: (() => void) | null = null
    onerror: (() => void) | null = null
    play = vi.fn(async () => undefined)
    pause = vi.fn()
    removeAttribute = vi.fn()
    load = vi.fn()
  }

  async function configureLocalAudio(AudioClass = ListeningAudio) {
    vi.stubGlobal('Audio', AudioClass)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:read-aloud-test')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    useTtsProvider().config = {
      order: ['local'],
      local: {
        provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:8880/v1',
        model: 'kokoro', voice: 'af_heart', hasApiKey: false
      },
      cloud: null,
      remoteAudioCacheSize: 4
    }
    await flushPromises()
  }

  it.each(['success', 'failure'])('hides the old translation and blocks Listen during book discovery (%s)', async (outcome) => {
    const reader = useReader()
    const book = reader.books[0]!
    let resolveBooks!: (books: BookEntry[]) => void
    let rejectBooks!: (error: Error) => void
    const pendingBooks = new Promise<BookEntry[]>((resolve, reject) => {
      resolveBooks = resolve
      rejectBooks = reject
    })
    const books = vi.spyOn(api, 'books').mockReturnValue(pendingBooks)
    const chapter = vi.spyOn(api, 'chapter').mockResolvedValue(passageWithText('WEB', book, 1, 'New translation text'))
    const speech = vi.spyOn(api, 'ttsSpeech').mockResolvedValue(new Blob(['audio']))
    useLibrary().modules.push({ ...pathologicalModule, name: 'WEB', abbreviation: 'WEB', installed: true })
    await configureLocalAudio()

    const listen = wrapper.get<HTMLButtonElement>('button.listen')
    expect(listen.element.disabled).toBe(false)
    expect(wrapper.get('.reading').text()).toContain('In the beginning was the Word')
    const picker = wrapper.get('[aria-controls="reader-translation-picker"]')
    await picker.trigger('click')
    await wrapper.get('#reader-translation-picker button[title^="WEB —"]').trigger('click')

    expect(books).toHaveBeenCalledExactlyOnceWith('WEB')
    expect(chapter).not.toHaveBeenCalled()
    expect(picker.attributes('aria-label')).toContain('WEB,')
    expect(wrapper.get('.reading .loading').text()).toBe('Loading…')
    expect(listen.element.disabled).toBe(true)
    await listen.trigger('click')
    expect(speech).not.toHaveBeenCalled()

    if (outcome === 'failure') {
      rejectBooks(new Error('WEB book list unavailable'))
      await flushPromises()
      expect(wrapper.get('.reading [role="alert"]').text()).toBe('WEB book list unavailable')
      expect(wrapper.find('.reading [data-selection-text]').exists()).toBe(false)
      expect(listen.element.disabled).toBe(true)
      await listen.trigger('click')
      expect(speech).not.toHaveBeenCalled()
    } else {
      resolveBooks([book])
      await flushPromises()
      expect(chapter).toHaveBeenCalledExactlyOnceWith('WEB', 'John', 1)
      expect(wrapper.get('.reading .meta').text()).toContain('WEB')
      expect(wrapper.get('.reading [data-selection-text]').text()).toBe('New translation text')
      expect(listen.element.disabled).toBe(false)
    }
  })

  it('waits for Open today before playing and credits the chapter when its audio finishes', async () => {
    const reader = useReader()
    const book: BookEntry = { code: 'Gen', name: 'Genesis', chapters: 50, section: 'ot' }
    reader.$patch({ books: [book], book: book.code, chapter: 2, data: passageWithText('KJV', book, 2, 'Genesis two text') })
    const plan = useReadingPlan()
    plan.loaded = true
    plan.enabled = true
    vi.spyOn(plan, 'persist').mockImplementation(() => {})
    let resolveChapter!: (passage: ChapterPayload) => void
    const pendingChapter = new Promise<ChapterPayload>((resolve) => { resolveChapter = resolve })
    const chapter = vi.spyOn(api, 'chapter').mockReturnValue(pendingChapter)
    const speech = vi.spyOn(api, 'ttsSpeech').mockResolvedValue(new Blob(['audio'], { type: 'audio/mpeg' }))
    const audios: ListeningAudio[] = []
    await configureLocalAudio()
    vi.stubGlobal('Audio', class extends ListeningAudio {
      constructor() {
        super()
        audios.push(this)
      }
    })

    const listen = wrapper.get<HTMLButtonElement>('button.listen')
    expect(listen.element.disabled).toBe(false)
    expect(wrapper.get('.reading [data-selection-text]').text()).toBe('Genesis two text')
    await wrapper.get('[aria-controls="passage-tools"]').trigger('click')
    await wrapper.get('button.plan-open').trigger('click')

    expect(chapter).toHaveBeenCalledExactlyOnceWith('KJV', 'Gen', 1)
    expect(wrapper.get('[aria-controls="reader-book-picker"]').text()).toContain('Genesis 1')
    expect(wrapper.find('.reading [data-selection-text]').exists()).toBe(false)
    expect(listen.element.disabled).toBe(true)
    await listen.trigger('click')
    expect(speech).not.toHaveBeenCalled()
    expect(plan.chaptersRead).toBe(0)

    resolveChapter(passageWithText('KJV', book, 1, 'Genesis one text'))
    await flushPromises()
    expect(wrapper.get('.reading [data-selection-text]').text()).toBe('Genesis one text')
    expect(listen.element.disabled).toBe(false)
    await listen.trigger('click')
    await flushPromises()
    expect(speech.mock.calls.map(([, spoken]) => spoken)).toEqual(['Genesis one text'])
    expect(speech.mock.calls.map(([, , , module]) => module)).toEqual(['KJV'])
    expect(speech.mock.calls.map(([, , , , reference]) => reference)).toEqual([
      { module: 'KJV', book: 'Gen', chapter: 1, verse: 1, chunk: 0 }
    ])
    expect(plan.chaptersRead).toBe(0)

    expect(audios[0]?.onended).toBeTypeOf('function')
    audios[0]!.onended?.()
    await flushPromises()
    expect(wrapper.get('.listen-sub').text()).toBe('Chapter complete')
    expect(plan.isChapterRead('Gen', 1)).toBe(true)
    expect(plan.isChapterRead('Gen', 2)).toBe(false)
    expect(plan.chaptersRead).toBe(1)
  })

  it.each(['selected tail', 'forward seek', 'whole chapter', 'seek and recover'] as const)(
    'credits the scheduled chapter only when all its audio plays (%s)', async (mode) => {
      const reader = useReader()
      const book: BookEntry = { code: 'Gen', name: 'Genesis', chapters: 50, section: 'ot' }
      const passage = passageWithText('KJV', book, 1, 'Genesis first verse')
      passage.verses.push({ ...passage.verses[0]!, n: 2, text: 'Genesis final verse', segments: [{ kind: 'text', text: 'Genesis final verse' }] })
      reader.$patch({ books: [book], book: book.code, chapter: 1, data: passage })
      const plan = useReadingPlan()
      plan.loaded = true
      plan.enabled = true
      const persist = vi.spyOn(plan, 'persist').mockImplementation(() => {})
      const audios: ListeningAudio[] = []
      const speech = vi.spyOn(api, 'ttsSpeech').mockResolvedValue(new Blob(['audio']))
      await configureLocalAudio(class extends ListeningAudio {
        constructor() { super(); audios.push(this) }
      })
      if (mode === 'selected tail') await wrapper.get('.verse[data-verse="2"] .vnum').trigger('click')
      await wrapper.get('button.listen').trigger('click')
      await flushPromises()
      if (mode === 'selected tail') expect(speech.mock.calls.map(([, text]) => text)).toEqual(['Genesis final verse'])
      if (mode === 'forward seek' || mode === 'seek and recover') {
        await wrapper.get('[aria-label="Next verse"]').trigger('click')
        await flushPromises()
      }
      if (mode === 'seek and recover') {
        await wrapper.get('[aria-label="Previous verse"]').trigger('click')
        await flushPromises()
      }
      const full = mode === 'whole chapter' || mode === 'seek and recover'
      if (full) {
        audios[0]!.onended?.()
        await flushPromises()
        expect(plan.chaptersRead).toBe(0)
      }
      audios[0]!.onended?.()
      await flushPromises()
      expect(wrapper.get('.listen-sub').text()).toBe(full ? 'Chapter complete' : 'Playback complete')
      expect(wrapper.get('button.play').attributes('aria-label')).toBe(full ? 'Replay chapter' : 'Replay read-aloud')
      expect(plan.chaptersRead).toBe(full ? 1 : 0)
      expect(plan.firstUnreadToday).toEqual({ book: 'Gen', chapter: full ? 2 : 1 })
      expect(persist).toHaveBeenCalledTimes(full ? 1 : 0)
      if (full) {
        await wrapper.get('button.play').trigger('click')
        await flushPromises()
        audios[1]!.onended?.()
        await flushPromises()
        audios[1]!.onended?.()
        await flushPromises()
        expect(plan.chaptersRead).toBe(1)
        expect(persist).toHaveBeenCalledTimes(1)
      } else {
        if (!wrapper.find('button.plan-mark').exists()) await wrapper.get('[aria-controls="passage-tools"]').trigger('click')
        await wrapper.get('button.plan-mark').trigger('click')
        expect(plan.isChapterRead('Gen', 1)).toBe(true)
        expect(plan.todayComplete).toBe(true)
      }
    }
  )

  it('does not keep the scheduled loading presentation after a newer navigation', async () => {
    const reader = useReader()
    const book: BookEntry = { code: 'Gen', name: 'Genesis', chapters: 50, section: 'ot' }
    reader.$patch({ books: [book], book: book.code, chapter: 2, data: passageWithText('KJV', book, 2, 'Genesis two text') })
    const plan = useReadingPlan()
    plan.loaded = true
    plan.enabled = true
    let release!: (value: ChapterPayload) => void
    const pending = new Promise<ChapterPayload>(resolve => { release = resolve })
    vi.spyOn(api, 'chapter').mockReturnValueOnce(pending)
      .mockResolvedValueOnce(passageWithText('KJV', book, 3, 'Genesis three text'))
    await flushPromises()
    await wrapper.get('[aria-controls="passage-tools"]').trigger('click')
    await wrapper.get('button.plan-open').trigger('click')
    expect(wrapper.get('[aria-controls="reader-book-picker"]').text()).toContain('Genesis 1')
    await reader.setChapter(3)
    await flushPromises()
    expect(wrapper.get('.reading [data-selection-text]').text()).toBe('Genesis three text')
    expect(wrapper.get('[aria-controls="reader-book-picker"]').text()).toContain('Genesis 3')
    release(passageWithText('KJV', book, 1, 'Obsolete Genesis one'))
    await flushPromises()
    expect(wrapper.get('.reading [data-selection-text]').text()).toBe('Genesis three text')
    expect(wrapper.find('.scheduled-error').exists()).toBe(false)
  })

  it('keeps Close usable while preparing and cancels pending audio', async () => {
    const signals: AbortSignal[] = []
    vi.spyOn(api, 'ttsSpeech').mockImplementation((_provider, _text, signal) => {
      signals.push(signal!)
      return new Promise<Blob>(() => {})
    })
    await configureLocalAudio()
    await wrapper.get('button.listen').trigger('click')
    expect(wrapper.get('button.play').attributes('disabled')).toBeUndefined()
    const close = wrapper.get('[aria-label="Close read-aloud"]')
    expect(close.attributes('disabled')).toBeUndefined()
    await close.trigger('click')
    await flushPromises()
    expect(wrapper.find('.listenbar').exists()).toBe(false)
    expect(signals.length).toBeGreaterThan(0)
    expect(signals.every((signal) => signal.aborted)).toBe(true)
  })

  it('exposes Pause and Resume while preparing audio', async () => {
    await configureLocalAudio()
    vi.spyOn(api, 'ttsSpeech').mockImplementation(() => new Promise<Blob>(() => {}))
    await wrapper.get('button.listen').trigger('click')
    const control = wrapper.get('button.play')
    expect(control.attributes('disabled')).toBeUndefined()
    expect(control.attributes('aria-label')).toBe('Pause read-aloud')
    await control.trigger('click')
    expect(control.attributes('aria-label')).toBe('Resume read-aloud')
    expect(wrapper.get('.listen-sub').text()).toContain('Paused')
    await control.trigger('click')
    expect(control.attributes('aria-label')).toBe('Pause read-aloud')
    expect(wrapper.get('.listen-sub').text()).toContain('Preparing')
    await wrapper.get('[aria-label="Close read-aloud"]').trigger('click')
  })

  it('shows a static, text-labelled indicator while preparing audio in reduced motion', async () => {
    await configureLocalAudio()
    vi.spyOn(api, 'ttsSpeech').mockImplementation(() => new Promise<Blob>(() => {}))
    useSettings().setReduceMotion('on')
    await wrapper.get('button.listen').trigger('click')

    const control = wrapper.get('button.play')
    expect(control.attributes('aria-label')).toBe('Pause read-aloud')
    expect(control.attributes('aria-busy')).toBe('true')
    expect(control.get('.listen-spinner').classes()).toContain('static')
    expect(control.text()).toContain('Pause')

    useSettings().setReduceMotion('off')
    await flushPromises()
    expect(control.get('.listen-spinner').classes()).not.toContain('static')
    expect(control.text()).toContain('❚❚')
    await wrapper.get('[aria-label="Close read-aloud"]').trigger('click')
  })

  it('moves the verse highlight with audio and stops at chapter end', async () => {
    const audios: ListeningAudio[] = []
    await configureLocalAudio()
    vi.stubGlobal('Audio', class extends ListeningAudio {
      constructor() { super(); audios.push(this) }
    })
    vi.spyOn(api, 'ttsSpeech').mockResolvedValue(new Blob(['audio'], { type: 'audio/mpeg' }))
    useSettings().followAlong = true
    const assignedBackground = observeVerseBackgrounds()
    await wrapper.get('button.listen').trigger('click')
    await flushPromises()
    expect(assignedBackground(0)).toContain('color-mix')
    expect(assignedBackground(1)).not.toContain('color-mix')
    audios[0]!.onended?.()
    await flushPromises()
    expect(assignedBackground(0)).not.toContain('color-mix')
    expect(assignedBackground(1)).toContain('color-mix')
    audios[0]!.onended?.()
    await flushPromises()
    expect(wrapper.get('.listen-sub').text()).toBe('Chapter complete')
    expect(wrapper.get('button.play').attributes('aria-label')).toBe('Replay chapter')
    expect(audios[0]!.play).toHaveBeenCalledTimes(3) // unlock and two verses
  })

  it('uses no background tint for the spoken, highlighted or selected verse in E-ink', async () => {
    await configureLocalAudio()
    vi.spyOn(api, 'ttsSpeech').mockResolvedValue(new Blob(['audio'], { type: 'audio/mpeg' }))
    const settings = useSettings()
    const reader = useReader()
    reader.highlights = { 'KJV/John/1/1': '#ffcc00' }
    await wrapper.get('.verse[data-verse="2"] .vnum').trigger('click')
    await wrapper.get('button.listen').trigger('click')
    await flushPromises()

    const backgrounds = observeVerseBackgrounds()
    const spoken = wrapper.get('.verse[data-verse="2"]')
    expect(spoken.classes()).toEqual(expect.arrayContaining(['is-selected', 'is-reading']))
    settings.theme = 'eink'
    await flushPromises()
    expect(backgrounds(0)).toBe('transparent')
    expect(backgrounds(1)).toBe('transparent')
    expect(spoken.get('.reading-badge').text()).toBe('Reading')
  })

  it('keeps selection, saved highlight, and read-aloud markers on the same verse', async () => {
    await configureLocalAudio()
    vi.spyOn(api, 'ttsSpeech').mockResolvedValue(new Blob(['audio'], { type: 'audio/mpeg' }))
    const reader = useReader()
    reader.highlights = { 'KJV/John/1/1': '#ffcc00' }
    await wrapper.get('.verse[data-verse="1"] .vnum').trigger('click')
    const first = wrapper.get('.verse[data-verse="1"]')
    const second = wrapper.get('.verse[data-verse="2"]')
    expect(first.classes()).toEqual(expect.arrayContaining(['is-highlighted', 'is-selected']))
    expect(first.classes()).not.toContain('is-reading')

    await wrapper.get('button.listen').trigger('click')
    await flushPromises()
    expect(first.classes()).toEqual(expect.arrayContaining(['is-highlighted', 'is-selected', 'is-reading']))
    expect(second.classes()).toEqual(['verse'])

    useSettings().followAlong = false
    await flushPromises()
    expect(first.classes()).toEqual(expect.arrayContaining(['is-highlighted', 'is-selected']))
    expect(first.classes()).not.toContain('is-reading')
  })

  it.each([
    { book: 'John', bookName: 'John', expectedChapters: 1 },
    { book: 'Tob', bookName: 'Tobit', expectedChapters: 0 }
  ])('finishes read-aloud for $bookName and records $expectedChapters plan chapters', async ({ book, bookName, expectedChapters }) => {
    const reader = useReader()
    reader.book = book
    reader.data = {
      ...reader.data!, book, bookName,
      verses: [{ n: 1, text: 'A test verse.', notes: [], crossReferences: [], segments: [] }]
    }
    const plan = useReadingPlan()
    plan.loaded = true
    plan.enabled = true
    vi.spyOn(readingPlanDb, 'save').mockResolvedValue(undefined)
    vi.spyOn(api, 'ttsSpeech').mockResolvedValue(new Blob(['audio'], { type: 'audio/mpeg' }))
    const audios: ListeningAudio[] = []
    await configureLocalAudio(class extends ListeningAudio {
      constructor() { super(); audios.push(this) }
    })

    await wrapper.get('button.listen').trigger('click')
    await flushPromises()
    expect(wrapper.get('button.play').attributes('aria-label')).toBe('Pause read-aloud')
    expect(plan.chaptersRead).toBe(0)
    audios[0]!.onended?.()
    await flushPromises()

    expect(wrapper.get('.listen-sub').text()).toBe('Chapter complete')
    expect(plan.chaptersRead).toBe(expectedChapters)
  })

  it('shows chapter counts and a spinner before audio, then timeout and Retry, then pause after playback starts', async () => {
    vi.useFakeTimers()
    const speech = vi.spyOn(api, 'ttsSpeech').mockImplementation(() => new Promise<Blob>(() => {}))
    await configureLocalAudio()
    await wrapper.get('button.listen').trigger('click')
    expect(wrapper.get('.listen-sub').text()).toBe('Preparing local audio — 0 of 2 verses ready')
    const control = wrapper.get('button.play')
    expect(control.attributes('aria-label')).toBe('Pause read-aloud')
    expect(control.attributes('aria-busy')).toBe('true')
    expect(control.attributes('disabled')).toBeUndefined()
    expect(control.find('.listen-spinner').exists()).toBe(true)
    expect(control.text()).toContain('❚❚')
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('0')

    await vi.advanceTimersByTimeAsync(90_000)
    expect(wrapper.get('.listen-sub.error').text()).toContain('verse 1: audio request timed out after 90 seconds')
    expect(control.attributes('aria-label')).toBe('Retry')
    expect(control.text()).toBe('Retry')
    expect(control.attributes('disabled')).toBeUndefined()
    speech.mockResolvedValue(new Blob(['audio'], { type: 'audio/mpeg' }))
    await control.trigger('click')
    await flushPromises()
    expect(control.attributes('aria-label')).toBe('Pause read-aloud')
    expect(control.text()).toBe('❚❚')
    expect(wrapper.find('.listen-sub.error').exists()).toBe(false)
    await wrapper.get('[aria-label="Close read-aloud"]').trigger('click')
    expect(wrapper.find('.listenbar').exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows only newly usable audio in the preparation count and progress bar during fallback', async () => {
    const audios: ListeningAudio[] = []
    class TrackingAudio extends ListeningAudio {
      constructor() {
        super()
        audios.push(this)
      }
    }
    const pending: Array<(blob: Blob) => void> = []
    vi.spyOn(api, 'ttsSpeech').mockImplementation((tier) => tier === 'local'
      ? Promise.resolve(new Blob(['local audio']))
      : new Promise<Blob>(resolve => { pending.push(resolve) }))
    await configureLocalAudio(TrackingAudio)
    const provider = useTtsProvider()
    provider.config = {
      ...provider.config, order: ['local', 'cloud'],
      cloud: { provider: 'venice', baseUrl: 'https://api.venice.ai/api/v1', model: 'tts-kokoro', voice: 'af_sky', hasApiKey: true }
    }
    await flushPromises()
    await wrapper.get('button.listen').trigger('click')
    await flushPromises()
    expect(wrapper.get('button.play').attributes('aria-label')).toBe('Pause read-aloud')
    audios[0].onerror?.()
    await flushPromises()
    expect(pending).toHaveLength(2)
    expect(wrapper.get('.listen-sub').text()).toBe('Preparing cloud audio — 0 of 2 verses ready')
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('0')

    pending[1](new Blob(['second cloud audio']))
    await flushPromises()
    expect(wrapper.get('.listen-sub').text()).toBe('Preparing cloud audio — 1 of 2 verses ready')
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('50')
    pending[0](new Blob(['first cloud audio']))
    await flushPromises()
    expect(wrapper.get('button.play').attributes('aria-label')).toBe('Pause read-aloud')
    expect(wrapper.get('.listen-sub').text()).toContain('continuing with Cloud TTS')
  })

  it.each([
    [new ApiError(503, {}), 'HTTP 503'],
    [new ApiError(502, {}), 'HTTP 502'],
    [new TypeError('private network details'), 'network request failed']
  ])('renders a request failure with Retry: %s', async (failure, expected) => {
    vi.spyOn(api, 'ttsSpeech').mockRejectedValue(failure)
    await configureLocalAudio()
    useReader().selectVerse(2)
    await wrapper.get('button.listen').trigger('click')
    await flushPromises()
    expect(wrapper.get('.listen-sub.error').text()).toContain(expected)
    expect(wrapper.get('.listen-sub.error').text()).toContain('verse 2')
    expect(wrapper.get('button.play').text()).toBe('Retry')
    expect(wrapper.get('button.play').attributes('aria-label')).toBe('Retry')
    expect(wrapper.get('button.play').attributes('disabled')).toBeUndefined()
  })
})

describe('reader verse spacing', () => {
  it('renders the LSV Psalm 23 poetry marker as a line break between the two lines', async () => {
    const reader = useReader()
    reader.moduleName = 'LSV'
    reader.book = 'Ps'
    reader.chapter = 23
    reader.data = {
      module: 'LSV', book: 'Ps', bookName: 'Psalms', chapter: 23,
      verses: [{ n: 2, ...parseVerseMarkup(lsvPoetryVerse.markup, 'LSV') }]
    }
    await flushPromises()

    const prose = wrapper.get('[data-verse="2"] [data-selection-text]').element.cloneNode(true) as HTMLElement
    const breaks = prose.querySelectorAll('br')
    expect(breaks).toHaveLength(1)
    breaks[0]!.replaceWith('\n')
    expect(prose.textContent).toBe(lsvPoetryVerse.lines.join('\n'))
  })

  it.each([
    [true, true], [true, false], [false, true], [false, false]
  ])('preserves quotes and brackets with Strong’s=%s and footnotes=%s', async (strongs, footnotes) => {
    const parsed = parseVerseMarkup(
      'And God says, “<q>[<transChange type="added">' +
      '<div class="sword-markup sword-note">Added word.</div>' +
      '<w lemma="strong:H216">Let light be</w></transChange>]</q>”.'
    )
    useReader().data!.verses = [{ n: 1, ...parsed }]
    useSettings().showStrongs = strongs
    useSettings().showFootnotes = footnotes
    await flushPromises()
    const verse = wrapper.get('.verse').element.cloneNode(true) as HTMLElement
    verse.querySelectorAll('.vnum, .noteref').forEach((element) => element.remove())
    expect(verse.textContent?.trim()).toBe('And God says, “[Let light be]”.')
    expect(wrapper.findAll('button.wtap')).toHaveLength(strongs ? 1 : 0)
    expect(wrapper.findAll('.noteref')).toHaveLength(footnotes ? 1 : 0)
  })
})

describe('inline verse notes', () => {
  const rangeNote = {
    id: 'range-note', title: 'The Word', body: 'Original', refs: ['John 1:1–2 · KJV'],
    tags: ['study'], createdAt: 1, updatedAt: 1
  }
  function button(label: string) {
    return wrapper.findAll('button').find((entry) => entry.text() === label)!
  }
  async function beginNote() {
    await wrapper.get('button.vnum').trigger('keydown', { key: 'F10', shiftKey: true })
    await flushPromises()
    const action = [...document.querySelectorAll<HTMLButtonElement>('.passage-actions button')]
      .find((entry) => entry.textContent?.trim() === 'Note')!
    action.click()
    await flushPromises()
  }

  it('recovers a failed quoted draft after unmount on another chapter and retries its original reference', async () => {
    const create = vi.spyOn(api, 'createNote')
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async seed => ({ ...rangeNote, ...seed }))
    const first = firstText(wrapper.get('[data-selection-text]').element)
    await selectText(first, 7, first, 16)
    textAction('Note').click()
    await flushPromises()
    await wrapper.get('[aria-label="Note title"]').setValue('Opening thought')
    const body = '> beginning\n\nMy reflection'
    await wrapper.get('[aria-label="Note body"]').setValue(body)
    await wrapper.get('.note-composer').trigger('submit')
    await flushPromises()
    expect(wrapper.get('.note-composer [role="alert"]').text()).toContain('offline')

    wrapper.unmount()
    const reader = useReader()
    reader.chapter = 2
    reader.data = { ...reader.data!, chapter: 2 }
    wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [getActivePinia()!] } })
    await flushPromises()
    expect(wrapper.get('.note-anchor').text()).toBe('John 1:1 · KJV')
    expect(wrapper.get('[aria-label="Note title"]').element).toHaveProperty('value', 'Opening thought')
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', body)
    expect(wrapper.get('.note-composer [role="alert"]').text()).toContain('offline')
    await wrapper.get('.note-composer').trigger('submit')
    await flushPromises()
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenLastCalledWith({ title: 'Opening thought', body, tags: [], refs: ['John 1:1 · KJV'] })
    expect(wrapper.find('.note-composer').exists()).toBe(false)
    wrapper.unmount()
    wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [getActivePinia()!] } })
    await flushPromises()
    expect(wrapper.find('.note-composer').exists()).toBe(false)
  })

  it('shares the pending creation across a remount and clears the recovered composer only on acknowledgement', async () => {
    let finish!: (note: typeof rangeNote) => void
    const create = vi.spyOn(api, 'createNote').mockReturnValue(new Promise(resolve => { finish = resolve }))
    await beginNote()
    await wrapper.get('[aria-label="Note body"]').setValue('Still pending')
    await wrapper.get('.note-composer').trigger('submit')
    wrapper.unmount()
    wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [getActivePinia()!] } })
    await flushPromises()
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', 'Still pending')
    expect(wrapper.get('button.note-save').attributes('disabled')).toBeDefined()
    await wrapper.get('.note-composer').trigger('submit')
    expect(create).toHaveBeenCalledOnce()
    finish({ ...rangeNote, body: 'Still pending', refs: ['John 1:1 · KJV'] })
    await flushPromises()
    expect(wrapper.find('.note-composer').exists()).toBe(false)
    expect(useNotes().list[0]?.body).toBe('Still pending')
  })

  it('keeps distinct Read and Study drafts and clears both on the existing account reset', async () => {
    const notes = useNotes()
    notes.activateUser('reader-a')
    await beginNote()
    await wrapper.get('[aria-label="Note title"]').setValue('Read draft')
    await wrapper.get('[aria-label="Note body"]').setValue('Private read text')
    wrapper.unmount()
    vi.spyOn(api, 'compare').mockResolvedValue({ bookName: 'John', translations: [] })
    const pinia = getActivePinia()!
    useReader().selectVerse(2)
    const study = mount(StudyScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    try {
      await flushPromises()
      study.get<HTMLElement>('.notes-disclosure summary').element.click()
      await study.get('[aria-label="Note body"]').setValue('Private study text')
      expect(study.get('.note-box .sub').text()).toBe('John 1:2 · KJV')
    } finally { study.unmount() }
    wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    await flushPromises()
    expect(wrapper.get('.note-anchor').text()).toBe('John 1:1 · KJV')
    expect(wrapper.get('[aria-label="Note title"]').element).toHaveProperty('value', 'Read draft')
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', 'Private read text')
    notes.activateUser('reader-b')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Private read text')
    expect((wrapper.find('[aria-label="Note body"]').exists() ? wrapper.get<HTMLTextAreaElement>('[aria-label="Note body"]').element.value : '')).toBe('')
    wrapper.unmount()
    const nextStudy = mount(StudyScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    try {
      await flushPromises()
      expect(nextStudy.get('[aria-label="Note body"]').element).toHaveProperty('value', '')
      expect(nextStudy.get('.notes-disclosure').attributes('open')).toBeUndefined()
    } finally { nextStudy.unmount() }
    wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [pinia] } })
    await flushPromises()
    expect(wrapper.find('.note-composer').exists()).toBe(false)
  })

  it('restores a title-only draft, then explicitly discards it and restores verse focus', async () => {
    await beginNote()
    await wrapper.get('[aria-label="Note title"]').setValue('Title only')
    wrapper.unmount()
    wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [getActivePinia()!] } })
    await flushPromises()
    expect(wrapper.get('[aria-label="Note title"]').element).toHaveProperty('value', 'Title only')
    expect(wrapper.get('button.note-save').attributes('disabled')).toBeDefined()
    await wrapper.get('button.note-discard').trigger('click')
    expect(wrapper.find('.note-composer').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[aria-label="Select verse 1"]').element)
    wrapper.unmount()
    wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [getActivePinia()!] } })
    await flushPromises()
    expect(wrapper.find('.note-composer').exists()).toBe(false)
  })

  it('does not let an old account’s pending create clear or populate the next account’s draft', async () => {
    const notes = useNotes()
    notes.activateUser('reader-a')
    let acknowledge!: (note: typeof rangeNote) => void
    vi.spyOn(api, 'createNote').mockReturnValue(new Promise(resolve => { acknowledge = resolve }))
    await beginNote()
    await wrapper.get('[aria-label="Note body"]').setValue('Old account')
    await wrapper.get('.note-composer').trigger('submit')
    wrapper.unmount()
    notes.activateUser('reader-b')
    wrapper = mount(ReadScreen, { attachTo: document.body, global: { plugins: [getActivePinia()!] } })
    await flushPromises()
    expect(wrapper.find('.note-composer').exists()).toBe(false)
    await beginNote()
    await wrapper.get('[aria-label="Note body"]').setValue('New account')
    acknowledge({ ...rangeNote, body: 'Old account' })
    await flushPromises()
    expect(notes.list).toEqual([])
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', 'New account')
    expect(wrapper.get('button.note-save').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('.inline-confirmation').exists()).toBe(false)
  })

  it('focuses before the Note click returns and keeps input delivered before Vue renders', async () => {
    const first = firstText(wrapper.get('[data-selection-text]').element)
    await selectText(first, 7, first, 16)
    textAction('Note').click()
    // Deliberately do not yield: nextTick focus loses this first input.
    const editor = document.activeElement as HTMLTextAreaElement
    expect(editor.getAttribute('aria-label')).toBe('Note body')
    expect(editor.value).toBe('> beginning\n\n')
    expect(editor.selectionStart).toBe(editor.value.length)
    editor.setRangeText('First keystrokes', editor.selectionStart, editor.selectionEnd, 'end')
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    document.dispatchEvent(new Event('selectionchange'))
    await flushPromises()
    expect(document.activeElement).toBe(editor)
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', '> beginning\n\nFirst keystrokes')
    expect(textActions()).toBeNull()
    expect(window.getSelection()!.isCollapsed).toBe(true)
  })

  it('focuses synchronously from passage actions and preserves a draft when another anchor is rejected', async () => {
    await wrapper.get('button.vnum').trigger('keydown', { key: 'F10', shiftKey: true })
    const action = () => [...document.querySelectorAll<HTMLButtonElement>('.passage-actions button')]
      .find((entry) => entry.textContent?.trim() === 'Note')!
    action().click()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Note body')
    await wrapper.get('[aria-label="Note body"]').setValue('Keep my draft')
    await wrapper.findAll('button.vnum')[1]!.trigger('keydown', { key: 'F10', shiftKey: true })
    action().click()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Note body')
    await flushPromises()
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', 'Keep my draft')
    expect(wrapper.get('.note-anchor').text()).toBe('John 1:1 · KJV')
    expect(wrapper.get('[role="alert"]').text()).toContain('Save the current note')
    expect(wrapper.findAll('.note-composer')).toHaveLength(1)
  })

  it('reuses the editor when a blank draft moves backwards and removes its host on unmount', async () => {
    await wrapper.findAll('button.vnum')[1]!.trigger('keydown', { key: 'F10', shiftKey: true })
    const action = [...document.querySelectorAll<HTMLButtonElement>('.passage-actions button')]
      .find((entry) => entry.textContent?.trim() === 'Note')!
    action.click()
    const editor = document.activeElement
    await flushPromises()
    await beginNote()
    expect(document.activeElement).toBe(editor)
    expect(wrapper.get('.note-anchor').text()).toBe('John 1:1 · KJV')
    expect(wrapper.get('.note-composer').element.parentElement?.previousElementSibling?.getAttribute('data-verse')).toBe('1')
    const host = editor?.parentElement?.parentElement
    wrapper.unmount()
    expect(host?.isConnected).toBe(false)
    expect(host?.querySelector('textarea')).toBeNull()
    // Keep the shared cleanup and stores exercised after a normal remount too.
    wrapper = mount(ReadScreen, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.find('.note-composer').exists()).toBe(false)
  })

  it('preserves a newer unrelated selection while a delete is pending and after it succeeds', async () => {
    let finishDelete!: () => void
    vi.spyOn(api, 'deleteNote').mockImplementation(() => new Promise<void>((resolve) => { finishDelete = resolve }))
    const reader = useReader()
    useNotes().list = [{ ...rangeNote, refs: ['John 1:1 · KJV'] }]
    reader.selectVerse(1)
    await flushPromises()
    await wrapper.get('.verse-note-marker').trigger('click')
    await button('Delete note').trigger('click')
    expect(button('Delete note').attributes('disabled')).toBeDefined()
    expect(reader.selectedVerses).toEqual([1])
    reader.selectVerse(2)
    const prose = firstText(wrapper.findAll('[data-selection-text]')[1]!.element)
    await selectText(prose, 0, prose, 8)
    finishDelete()
    await flushPromises()
    expect(wrapper.find('.inline-note').exists()).toBe(false)
    expect(reader.selectedVerses).toEqual([2])
    expect(window.getSelection()!.toString()).toBe('The same')
    expect(textActions()).not.toBeNull()
  })

  it('keeps markers through a real translation switch and opens a range note once beneath its last verse', async () => {
    const notes = useNotes()
    notes.list = [rangeNote,
      { ...rangeNote, id: 'bad', refs: ['John 1:0', 'John 1:2–1', 'not a reference'] },
      { ...rangeNote, id: 'other', refs: ['John 2:1'] }
    ]
    await flushPromises()
    expect(wrapper.findAll('.verse-note-marker')).toHaveLength(2)
    expect(wrapper.find('.inline-note').exists()).toBe(false)
    vi.spyOn(api, 'books').mockResolvedValue(useReader().books)
    vi.spyOn(api, 'chapter').mockResolvedValue({ ...useReader().data!, module: 'WEB' })
    vi.spyOn(api, 'verseMappings').mockResolvedValue([{ module: 'KJV', verses: [1, 2].map(verse => ({ verse, targets: [{ book: 'John', chapter: 1, verseStart: verse, verseEnd: verse }] })) }])
    await useReader().setModule('WEB')
    await flushPromises()
    expect(wrapper.findAll('.verse-note-marker')).toHaveLength(2)
    const marker = wrapper.get('.verse-note-marker')
    ;(marker.element as HTMLElement).focus()
    await userEvent.setup().keyboard('{Enter}')
    await flushPromises()
    expect(wrapper.findAll('.inline-note')).toHaveLength(1)
    const entry = wrapper.get('.inline-note')
    expect(entry.element.previousElementSibling?.getAttribute('data-verse')).toBe('2')
    expect(useReader().selectedVerses).toEqual([])
    expect(document.activeElement?.textContent?.trim()).toBe('Edit note')
  })

  it('maps a split verse, retains legacy coordinate fallback, and hides unsupported notes', async () => {
    const reader = useReader()
    const note = { ...rangeNote, refs: ['3 John 1:14 · KJV'] }
    useNotes().list = [note, { ...note, id: 'unavailable', refs: ['3 John 1:15 · Missing'] }, { ...note, id: 'legacy', refs: ['3 John 1:13'] }]
    const map = vi.spyOn(api, 'verseMappings').mockResolvedValue([{ module: 'KJV', verses: [14, 15].map(verse => ({ verse, targets: [{ book: '3John', chapter: 1, verseStart: 14, verseEnd: 14 }] })) }])
    reader.$patch({ moduleName: 'Geneva1599', book: '3John', chapter: 1,
      books: [{ code: '3John', name: '3 John', chapters: 1, section: 'nt' }],
      data: { module: 'Geneva1599', book: '3John', bookName: '3 John', chapter: 1, verses: [13, 14, 15].map(n => ({ n, text: `Verse ${n}`, segments: [{ kind: 'text', text: `Verse ${n}` }], notes: [], crossReferences: [] })) }
    })
    await flushPromises()
    expect(map).toHaveBeenCalledExactlyOnceWith('Geneva1599', '3John', 1, ['KJV', 'Missing'])
    for (const verse of [13, 14, 15]) expect(wrapper.find(`[data-verse="${verse}"] .verse-note-marker`).exists()).toBe(true)
    expect(wrapper.findAll('.verse-note-marker')).toHaveLength(3)
    expect(useNotes().list[0]!.refs).toEqual(['3 John 1:14 · KJV'])
    await wrapper.get('[data-verse="15"] .verse-note-marker').trigger('click')
    expect(wrapper.findAll('.inline-note')).toHaveLength(1)
    expect(wrapper.get('.inline-note').element.previousElementSibling?.getAttribute('data-verse')).toBe('15')
  })

  it('blocks whitespace, preserves a failed create and its verse anchor offline, then confirms its Journal destination', async () => {
    const create = vi.spyOn(api, 'createNote').mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ ...rangeNote, refs: ['John 1:1 · KJV'], body: 'Keep this' })
    const go = vi.spyOn(useUi(), 'go').mockImplementation(() => {})
    await beginNote()
    expect(wrapper.find('.rail-side .note-composer').exists()).toBe(false)
    expect(wrapper.get('.note-composer').element.parentElement?.previousElementSibling?.getAttribute('data-verse')).toBe('1')
    await wrapper.get('[aria-label="Note body"]').setValue('  \n ')
    await wrapper.get('.note-composer').trigger('submit')
    expect(create).not.toHaveBeenCalled()
    await wrapper.get('[aria-label="Note title"]').setValue('Draft')
    await wrapper.get('[aria-label="Note body"]').setValue('Keep this')
    await wrapper.get('.note-composer').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Failed to fetch')
    expect(wrapper.find('.inline-confirmation').exists()).toBe(false)
    useReader().selectedVerse = 2
    await flushPromises()
    expect(wrapper.get('.note-anchor').text()).toBe('John 1:1 · KJV')
    expect(wrapper.get('[aria-label="Note body"]').element).toHaveProperty('value', 'Keep this')
    await wrapper.get('.note-composer').trigger('submit')
    await flushPromises()
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Draft', body: 'Keep this', refs: ['John 1:1 · KJV'] }))
    expect(wrapper.get('.inline-confirmation').text()).toContain('Note filed under John 1:1 · KJV')
    await wrapper.get('.inline-confirmation a').trigger('click')
    expect(useNotes().currentId).toBe('range-note')
    expect(go).toHaveBeenCalledWith('journal')
    expect(wrapper.find('.note-composer').exists()).toBe(false)
  })


  it('retains offline inline edits across remount/account draft recovery and retries the right note', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const update = vi.spyOn(api, 'updateNote').mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce({ ...rangeNote, body: 'Offline edit' })
    const notes = useNotes()
    notes.activateUser('inline-reader')
    notes.list = [rangeNote, { ...rangeNote, id: 'other', refs: [] }]
    notes.select('other')
    await flushPromises()
    await wrapper.get('.verse-note-marker').trigger('click')
    await button('Edit note').trigger('click')
    await wrapper.get('[aria-label="Edit note body"]').setValue('Offline edit')
    // Editing inline must not move the Journal's current note or save it accidentally.
    expect(notes.currentId).toBe('other')
    await vi.advanceTimersByTimeAsync(400)
    expect(wrapper.get('.inline-note [role="alert"]').text()).toContain('offline')
    expect(notes.dirty['range-note']).toBe(true)
    wrapper.unmount()
    notes.activateUser('inline-reader')
    wrapper = mount(ReadScreen, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('.verse-note-marker').trigger('click')
    expect(wrapper.get('.inline-note').text()).toContain('Offline edit')
    await button('Retry').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(update).toHaveBeenLastCalledWith('range-note', expect.objectContaining({ body: 'Offline edit', tags: ['study'], refs: rangeNote.refs }), false)
    expect(notes.dirty).toEqual({})
    expect(wrapper.find('.inline-note [role="alert"]').exists()).toBe(false)
  })

  it('keeps a note on failed delete, preserves undo after failed restore, and restores beneath its range', async () => {
    const remove = vi.spyOn(api, 'deleteNote').mockRejectedValueOnce(new Error('Forbidden')).mockResolvedValueOnce()
    vi.spyOn(api, 'createNote').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...rangeNote, id: 'restored' })
    const notes = useNotes()
    notes.list = [rangeNote]
    const reader = useReader()
    reader.selectVerse(1)
    reader.extendSelection(2)
    reader.highlights = { 'KJV/John/1/1': '#ffcc00' }
    await flushPromises()
    await wrapper.get('.verse-note-marker').trigger('click')
    const prose = firstText(wrapper.get('[data-selection-text]').element)
    await selectText(prose, 0, prose, 6)
    await button('Delete note').trigger('click')
    await flushPromises()
    expect(wrapper.get('.inline-note [role="alert"]').text()).toContain('Forbidden')
    expect(wrapper.findAll('.verse-note-marker')).toHaveLength(2)
    expect(wrapper.find('.inline-undo').exists()).toBe(false)
    expect(reader.selectedVerses).toEqual([1, 2])
    expect(window.getSelection()!.isCollapsed).toBe(false)
    await button('Delete note').trigger('click')
    await flushPromises()
    expect(remove).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.verse-note-marker').exists()).toBe(false)
    expect(reader.selectedVerses).toEqual([])
    expect(window.getSelection()!.isCollapsed).toBe(true)
    expect(textActions()).toBeNull()
    expect(reader.highlights).toEqual({ 'KJV/John/1/1': '#ffcc00' })
    expect(wrapper.findAll('.verse')[1]!.attributes('style')).toContain('background: transparent')
    await button('Undo').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not restore note: offline')
    expect(wrapper.find('.inline-undo').exists()).toBe(true)
    await button('Undo').trigger('click')
    await flushPromises()
    expect(wrapper.find('.inline-undo').exists()).toBe(false)
    expect(wrapper.get('.inline-note').attributes('data-note-id')).toBe('restored')
    expect(wrapper.get('.inline-note').element.previousElementSibling?.getAttribute('data-verse')).toBe('2')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})

describe('reader header text size control', () => {
  it('dismisses on an outside click without taking focus from the chosen control', async () => {
    const header = wrapper.get<HTMLElement>('.topbar').element
    const button = getByRole(header, 'button', { name: 'Text size' })
    fireEvent.click(button)
    await flushPromises()
    expect(queryByRole(header, 'group', { name: 'Scripture text size' })).not.toBeNull()

    const outside = document.createElement('button')
    outside.textContent = 'Outside control'
    document.body.append(outside)
    try {
      outside.focus()
      fireEvent.click(outside)
      await flushPromises()
      expect(queryByRole(header, 'group', { name: 'Scripture text size' })).toBeNull()
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(outside)
    } finally {
      outside.remove()
    }
  })

  it('opens Aa, changes and announces text scale within bounds, and restores focus on Escape', async () => {
    const header = wrapper.get<HTMLElement>('.topbar').element
    const button = getByRole(header, 'button', { name: 'Text size' })
    const settings = useSettings()
    const bump = vi.spyOn(settings, 'bumpTextScale')
    expect(button.textContent?.trim()).toBe('Aa')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(queryByRole(header, 'group', { name: 'Scripture text size' })).toBeNull()
    fireEvent.click(button)
    await flushPromises()
    const popover = getByRole(header, 'group', { name: 'Scripture text size' })
    const decrease = getByRole(popover, 'button', { name: 'Decrease scripture text size' })
    const increase = getByRole(popover, 'button', { name: 'Increase scripture text size' })
    const announcement = popover.querySelector('[aria-live="polite"]')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(decrease)
    expect(announcement?.textContent).toBe('100%')

    fireEvent.click(increase)
    await flushPromises()
    expect(bump).toHaveBeenLastCalledWith(0.05)
    expect(settings.textScale).toBe(1.05)
    expect(announcement?.textContent).toBe('105%')
    fireEvent.click(decrease)
    await flushPromises()
    expect(bump).toHaveBeenLastCalledWith(-0.05)
    expect(settings.textScale).toBe(1)
    expect(announcement?.textContent).toBe('100%')

    // Drive the real store through the popover, including an extra click at each bound.
    for (let i = 0; i < 8; i++) fireEvent.click(increase)
    await flushPromises()
    expect(settings.textScale).toBe(1.4)
    expect(announcement?.textContent).toBe('140%')
    fireEvent.click(increase)
    await flushPromises()
    expect(settings.textScale).toBe(1.4)
    expect(announcement?.textContent).toBe('140%')
    for (let i = 0; i < 10; i++) fireEvent.click(decrease)
    await flushPromises()
    expect(settings.textScale).toBe(0.9)
    expect(announcement?.textContent).toBe('90%')
    fireEvent.click(decrease)
    await flushPromises()
    expect(settings.textScale).toBe(0.9)
    expect(announcement?.textContent).toBe('90%')
    expect(bump.mock.calls.filter(([delta]) => delta === 0.05)).toHaveLength(10)
    expect(bump.mock.calls.filter(([delta]) => delta === -0.05)).toHaveLength(12)

    decrease.focus()
    fireEvent.keyDown(decrease, { key: 'Escape' })
    await flushPromises()
    expect(queryByRole(header, 'group', { name: 'Scripture text size' })).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button)
  })
})
