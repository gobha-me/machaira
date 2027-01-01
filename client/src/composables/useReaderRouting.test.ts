// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, ref } from 'vue'
import { createWebHashHistory, RouterView } from 'vue-router'
import { getByRole, queryByRole } from '@testing-library/dom'
import { createAppRouter } from '../router'
import { api, type BookEntry } from '../services/api'
import { useLibrary } from '../stores/library'
import { useReader } from '../stores/reader'
import { deferred } from '../test/fixtures/deferred'
import { pathologicalModule } from '../test/fixtures/moduleInfo'
import { useReaderRouting } from './useReaderRouting'

const books: BookEntry[] = [
  { code: 'Matt', name: 'Matthew', chapters: 28, section: 'nt' },
  { code: 'Mark', name: 'Mark', chapters: 16, section: 'nt' },
  { code: 'Luke', name: 'Luke', chapters: 24, section: 'nt' },
  { code: 'John', name: 'John', chapters: 21, section: 'nt' }
]
const references = [
  { book: 'John', chapter: 3, verseStart: 5, verseEnd: 5 },
  { book: 'John', chapter: 3, verseStart: 12, verseEnd: 12 },
  { book: 'Mark', chapter: 2, verseStart: 5, verseEnd: 5 },
  { book: 'Matt', chapter: 4, verseStart: 6, verseEnd: 6 }
]
const origin = '/read/WEB/Luke/5/12'
const firstDetour = '/read/WEB/John/3/5'
const cursorKey = 'sword.reader.pos.v2:reader'
const anchorKey = 'sword.reader.return.v1:reader'
const pill = () => queryByRole(document.body, 'button', { name: 'Back to Luke 5:12' })
const cursor = () => JSON.parse(localStorage.getItem(cursorKey) ?? 'null') as unknown
let app: Awaited<ReturnType<typeof start>>

beforeEach(() => {
  window.history.replaceState(null, '', '/')
  localStorage.clear()
  sessionStorage.clear()
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network request'))
  vi.spyOn(api, 'readingCursor').mockResolvedValue(null)
  vi.spyOn(api, 'saveReadingCursor').mockImplementation(async value => value)
  vi.spyOn(api, 'crossReferenceMap').mockResolvedValue({ nodes: [], edges: [], totalLinks: 0, matchedLinks: 0 })
  vi.spyOn(api, 'books').mockResolvedValue(books)
  vi.spyOn(api, 'chapter').mockImplementation(async (module, book, chapter) => ({
    module, book, chapter, bookName: books.find(entry => entry.code === book)!.name,
    verses: Array.from({ length: 20 }, (_, index) => ({
      n: index + 1, text: 'Fixture reading text.', segments: [], notes: [], crossReferences: []
    }))
  }))
})

afterEach(() => {
  app?.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function start(path?: string, userId = 'reader') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const reader = useReader()
  reader.activateUser(userId)
  const library = useLibrary()
  library.modules = [{ ...pathologicalModule, id: 'WEB', name: 'WEB', installed: true }]
  library.loaded = true
  const history = createWebHashHistory()
  const router = createAppRouter(history)
  await router.push(path ?? history.location)
  const ready = ref(false)
  let initialize!: () => Promise<void>
  const root = defineComponent({
    setup() {
      initialize = useReaderRouting(ready).initialize
      return () => ready.value ? h(RouterView) : null
    }
  })
  const wrapper = mount(root, { attachTo: document.body, global: { plugins: [pinia, router] } })
  await initialize()
  ready.value = true
  await flushPromises()
  return {
    reader, router, wrapper,
    stop() {
      wrapper.unmount()
      reader.activateUser(null)
      history.destroy()
    }
  }
}

async function follow(index: number) {
  expect(await app.reader.openAvailableRef(references[index]!)).toEqual({ ok: true })
  await flushPromises()
  expect(pill()).not.toBeNull()
}

async function traverseHistory(direction: 'back' | 'forward', path: string) {
  const from = app.router.currentRoute.value.path
  window.history[direction]()
  await vi.waitFor(() => expect(app.router.currentRoute.value.path, `${direction} from ${from}`).toBe(path))
  await flushPromises()
}

it('keeps one return place through four references, history and a new Reader instance', async () => {
  app = await start(origin)
  app.wrapper.get<HTMLElement>('.body').element.scrollTop = 416
  for (let index = 0; index < references.length; index += 1) await follow(index)
  expect(pill()?.textContent?.trim()).toBe('← Back to Luke 5:12')
  expect(cursor()).toMatchObject({ book: 'Luke', chapter: 5 })
  for (const target of ['/read/WEB/Mark/2/5', '/read/WEB/John/3/12', '/read/WEB/John/3/5']) {
    await traverseHistory('back', target)
    expect(app.reader.selectedVerse).toBe(Number(target.split('/').at(-1)))
    expect(pill()).not.toBeNull()
  }
  app.stop()
  app = await start()
  expect(app.reader.selectedVerse).toBe(5)
  expect(pill()).not.toBeNull()
  expect(cursor()).toMatchObject({ book: 'Luke', chapter: 5 })
  pill()?.click()
  await flushPromises()
  expect(pill()).toBeNull()
  expect(app.wrapper.get('.read h1').text()).toBe('Luke 5')
  expect(app.wrapper.get('.body').element.scrollTop).toBe(416)
  expect(app.wrapper.get('[data-returned]').attributes('data-verse')).toBe('12')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Select verse 12')
  expect(app.reader.returnAnchor).toBeNull()
})

it('regression: opening a Map target adopts ordinary reading and clears the old anchor', async () => {
  vi.spyOn(api, 'crossReferenceMap').mockResolvedValue({
    nodes: [
      { id: 'Mark', book: 'Mark', chapter: null, verse: null, label: 'Mark' },
      { id: 'Matt', book: 'Matt', chapter: null, verse: null, label: 'Matthew' }
    ],
    edges: [{ source: 'Mark', target: 'Matt', count: 1, sample: { source: 'Mark.2.7', target: 'Matt.9.2' } }],
    totalLinks: 1, matchedLinks: 1
  })
  vi.spyOn(api, 'resolveMapReference').mockResolvedValue({
    target: { book: 'Mark', chapter: 2, verseStart: 7, verseEnd: 7 }
  })
  app = await start(origin)
  await follow(0)
  await app.router.push('/map')
  await flushPromises()
  getByRole(document.body, 'button', { name: 'Show accessible list' }).click()
  await flushPromises()
  getByRole(document.body, 'button', { name: 'Mark 2:7' }).click()
  await vi.waitFor(() => expect(app.router.currentRoute.value.path).toBe('/read/WEB/Mark/2/7'))
  await flushPromises()
  expect(app.reader.selectedVerse).toBe(7)
  expect(pill()).toBeNull()
  expect.soft(cursor()).toMatchObject({ book: 'Mark', chapter: 2 })
  expect.soft(app.reader.returnAnchor).toBeNull()

  expect(await app.reader.openAvailableRef(references[0]!)).toEqual({ ok: true })
  await flushPromises()
  expect.soft(pill()).toBeNull()
  expect(queryByRole(document.body, 'button', { name: 'Back to Mark 2:7' })).not.toBeNull()
})

it.each([
  ['Next chapter: John 4', 'John', 4],
  ['Back to Luke 5:12', 'Luke', 5]
] as const)('ignores a late %s response after leaving Reader for Map', async (label, book, chapter) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  app = await start(origin)
  await vi.advanceTimersByTimeAsync(1000)
  expect(api.saveReadingCursor).toHaveBeenCalledTimes(1)
  await follow(0)
  const savedCursor = cursor()
  const savedAnchor = sessionStorage.getItem(anchorKey)
  const data = await api.chapter('WEB', book, chapter)
  const response = deferred<typeof data>()
  vi.mocked(api.chapter).mockClear().mockReturnValueOnce(response.promise)
  const controls = book === 'John'
    ? getByRole(document.body, 'navigation', { name: 'Chapter navigation above passage' }) : document.body
  getByRole(controls, 'button', { name: label }).click()
  expect(api.chapter).toHaveBeenCalledExactlyOnceWith('WEB', book, chapter)

  await app.router.push('/map')
  await flushPromises()
  expect(app.router.currentRoute.value.path).toBe('/map')
  response.resolve(data)
  await flushPromises()
  await vi.advanceTimersByTimeAsync(1000)
  expect.soft(cursor()).toEqual(savedCursor)
  expect.soft(api.saveReadingCursor).toHaveBeenCalledTimes(1)
  expect.soft(sessionStorage.getItem(anchorKey)).toBe(savedAnchor)

  await traverseHistory('back', firstDetour)
  expect(app.wrapper.get('.read h1').text()).toBe('John 3')
  expect(pill()).not.toBeNull()
})

it('keeps the active excursion across a Map reload and Back to Reader', async () => {
  app = await start(origin)
  await follow(0)
  const savedCursor = cursor()
  const savedAnchor = sessionStorage.getItem(anchorKey)
  await app.router.push('/map')
  app.stop()
  app = await start()

  expect(app.router.currentRoute.value.path).toBe('/map')
  expect.soft(sessionStorage.getItem(anchorKey)).toBe(savedAnchor)
  expect.soft(cursor()).toEqual(savedCursor)
  expect(pill()).toBeNull()
  await traverseHistory('back', firstDetour)
  expect.soft(cursor()).toEqual(savedCursor)
  expect(pill()).not.toBeNull()
})

it.each(['dismissed', 'expired'] as const)('leaves the %s excursion inactive after a Map reload and Back', async state => {
  app = await start(origin)
  await follow(0)
  if (state === 'dismissed') {
    getByRole(document.body, 'button', { name: 'Stay here, dismiss return to Luke 5:12' }).click()
    await flushPromises()
  }
  await app.router.push('/map')
  app.stop()
  if (state === 'expired') sessionStorage.removeItem(anchorKey)
  app = await start()

  await traverseHistory('back', firstDetour)
  expect(pill()).toBeNull()
  expect(app.reader.returnAnchor).toBeNull()
})

it('regression: Back into a dismissed excursion never shows a newer anchor', async () => {
  app = await start(origin)
  await follow(0)
  await follow(1)
  getByRole(document.body, 'button', { name: 'Stay here, dismiss return to Luke 5:12' }).click()
  await flushPromises()
  expect(await app.reader.openAvailableRef(references[2]!)).toEqual({ ok: true })
  await flushPromises()
  const newerPill = () => queryByRole(document.body, 'button', { name: 'Back to John 3:12' })
  expect(newerPill()).not.toBeNull()

  await traverseHistory('back', '/read/WEB/John/3/12')
  expect(newerPill()).toBeNull()
  await traverseHistory('back', '/read/WEB/John/3/5')
  expect(newerPill()).toBeNull()
  expect(cursor()).toMatchObject({ book: 'John', chapter: 3 })

  await traverseHistory('forward', '/read/WEB/John/3/12')
  expect(newerPill()).toBeNull()
  await traverseHistory('forward', '/read/WEB/Mark/2/5')
  expect(newerPill()).not.toBeNull()

  await traverseHistory('back', '/read/WEB/John/3/12')
  await traverseHistory('back', '/read/WEB/John/3/5')
  app.stop()
  app = await start()
  expect(newerPill()).toBeNull()
})

it('ignores legacy history and anchors with no excursion identity', async () => {
  sessionStorage.setItem(anchorKey, JSON.stringify({
    moduleName: 'WEB', book: 'Luke', bookName: 'Luke', chapter: 5, mode: 'scroll', offset: 416, verse: 12
  }))
  const legacyPath = '/read/WEB/John/3/5'
  window.history.replaceState({ readerDetour: 'reader' }, '', `/#${legacyPath}`)
  app = await start()
  expect(pill()).toBeNull()
  expect(app.reader.returnAnchor).toBeNull()
  expect(cursor()).toMatchObject({ book: 'John', chapter: 3 })
  expect(await app.reader.openAvailableRef(references[2]!)).toEqual({ ok: true })
  await flushPromises()
  const nextPill = () => queryByRole(document.body, 'button', { name: 'Back to John 3:5' })
  expect(nextPill()).not.toBeNull()
  await traverseHistory('back', legacyPath)
  expect(nextPill()).toBeNull()
})

it('restores an excursion only for the account that opened it', async () => {
  app = await start(origin)
  await follow(0)
  app.stop()
  app = await start(undefined, 'other-reader')
  expect(app.reader.selectedVerse).toBe(5)
  expect(pill()).toBeNull()
  expect(app.reader.returnAnchor).toBeNull()
  expect(localStorage.getItem(cursorKey)).toContain('Luke')
  app.stop()
  app = await start()
  expect(pill()).not.toBeNull()
})

it.each(['stay', 'scroll', 'step', 'picker'] as const)('adopts the reading place on %s', async action => {
  app = await start(origin)
  if (action !== 'picker') await follow(0)
  let book = 'John'
  let chapter = 3
  if (action === 'stay') {
    getByRole(document.body, 'button', { name: 'Stay here, dismiss return to Luke 5:12' }).click()
  } else if (action === 'scroll') {
    const body = app.wrapper.get<HTMLElement>('.body').element
    Object.defineProperties(body, { clientHeight: { value: 500 }, scrollHeight: { value: 2000 } })
    body.scrollTop = 420
    body.dispatchEvent(new Event('scroll'))
    expect(pill()).not.toBeNull()
    body.dispatchEvent(new WheelEvent('wheel', { deltaY: 400 }))
    body.scrollTop = 820
    body.dispatchEvent(new Event('scroll'))
  } else if (action === 'step') {
    chapter = 4
    getByRole(document.body, 'navigation', { name: 'Chapter navigation above passage' })
      .querySelector<HTMLButtonElement>('button:last-child')!.click()
  } else {
    book = 'Luke'
    chapter = 6
    await app.wrapper.get('.topbar .pick button').trigger('click')
    getByRole(document.body, 'button', { name: '6' }).click()
  }
  await flushPromises()
  expect(cursor()).toMatchObject({ book, chapter })
  expect(pill()).toBeNull()
  expect(app.reader.returnAnchor).toBeNull()
  expect(window.history.state.readerDetour).toBeNull()
})

it('reveals the mobile return control when the passage tools had focus', async () => {
  const matchMedia = window.matchMedia.bind(window)
  vi.spyOn(window, 'matchMedia').mockImplementation(query => {
    const media = matchMedia(query)
    if (query === '(max-width: 768px)') Object.defineProperty(media, 'matches', { value: true })
    return media
  })
  app = await start(origin)
  await app.wrapper.get('.tools-toggle').trigger('click')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Close passage tools')
  await follow(0)
  expect(app.wrapper.find('.tools-backdrop').exists()).toBe(false)
  expect(document.activeElement).toBe(pill())
})
