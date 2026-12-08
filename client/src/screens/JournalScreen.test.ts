// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import JournalScreen from './JournalScreen.vue'
import userEvent from '@testing-library/user-event'
import { getByRole } from '@testing-library/dom'
import { api, type ChapterPayload, type ConnectionNode, type Note } from '../services/api'
import { createMemoryHistory } from 'vue-router'
import { createAppRouter } from '../router'
import { useLibrary } from '../stores/library'
import { pathologicalModule } from '../test/fixtures/moduleInfo'
import ConnectionsGraph from '../components/ConnectionsGraph.vue'
import { deferred } from '../test/fixtures/deferred'
import { useNotes } from '../stores/notes'
import { useReader } from '../stores/reader'

const note: Note = {
  id: 'note', title: 'Keep this note', body: 'Content', tags: [], refs: [], createdAt: 1, updatedAt: 1
}
let wrapper: VueWrapper

beforeEach(() => {
  vi.restoreAllMocks()
  const pinia = createPinia()
  setActivePinia(pinia)
  useNotes().resetPersonalData()
  useReader().ready = true
  wrapper = mount(JournalScreen, { attachTo: document.body, global: { plugins: [pinia], stubs: { MarkdownEditor: true } } })
})
afterEach(() => {
  wrapper.unmount()
  document.body.innerHTML = ''
  useNotes().resetPersonalData()
})

it('exposes Journal as the page heading with or without a selected note', async () => {
  const heading = () => getByRole(document.body, 'heading', { name: 'Journal', level: 1 })
  expect(heading().classList.contains('jtitle')).toBe(true)
  useNotes().list = [note]
  useNotes().currentId = note.id
  await flushPromises()
  expect(heading().textContent?.trim()).toBe('Journal')
})

describe('journal mutation feedback', () => {
  it('renders a create failure even with an empty journal and permits retry', async () => {
    vi.spyOn(api, 'createNote').mockRejectedValueOnce(new Error('Create forbidden')).mockResolvedValueOnce(note)
    await wrapper.get('button.new').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Create forbidden')
    expect(useNotes().list).toEqual([])
    await wrapper.get('button.new').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('.title-input').element).toHaveProperty('value', note.title)
  })

  it('renders delete and restore failures, retains content, and restores through Undo', async () => {
    vi.spyOn(api, 'deleteNote').mockRejectedValueOnce(new Error('Delete forbidden')).mockResolvedValueOnce()
    vi.spyOn(api, 'createNote').mockRejectedValueOnce(new Error('Restore offline'))
      .mockResolvedValueOnce({ ...note, id: 'restored' })
    const notes = useNotes()
    notes.list = [note]
    notes.currentId = note.id
    await flushPromises()
    await wrapper.get('button.del').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Delete forbidden')
    expect(wrapper.get('.title-input').element).toHaveProperty('value', note.title)
    expect(wrapper.find('.undo-note').exists()).toBe(false)

    await wrapper.get('button.del').trigger('click')
    await flushPromises()
    expect(wrapper.find('.title-input').exists()).toBe(false)
    await wrapper.get('.undo-note button').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Restore offline')
    expect(wrapper.get('.undo-note button').attributes('disabled')).toBeUndefined()
    await wrapper.get('.undo-note button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('.undo-note').exists()).toBe(false)
    expect(notes.current).toMatchObject({ body: note.body, title: note.title })
  })
})


describe('Journal tag draft ownership', () => {
  const second = { ...note, id: 'second', title: 'Second note' }
  async function setup() {
    const notes = useNotes()
    notes.list = [note, second]
    notes.currentId = note.id
    await flushPromises()
    const input = () => wrapper.get<HTMLInputElement>('input.tag-input')
    const update = vi.spyOn(api, 'updateNote').mockImplementation(async (id, patch) => ({ ...notes.list.find(n => n.id === id)!, ...patch }))
    return { notes, input, update }
  }

  it('clears unsubmitted text when switching notes and saves ordinary tags only to their intended ID', async () => {
    const { notes, input, update } = await setup()
    await input().setValue('prayer')
    await wrapper.findAll('button.item')[1]!.trigger('click')
    expect(notes.currentId).toBe(second.id)
    expect(input().element.value).toBe('')
    await input().trigger('keydown.enter')
    notes.flushPending()
    await flushPromises()
    expect(update).not.toHaveBeenCalled()
    expect(notes.current?.tags).toEqual([])

    await input().setValue('  MeRcY  ')
    await input().trigger('keydown.enter')
    await input().setValue('MERCY')
    await input().trigger('keydown.enter')
    notes.flushPending()
    await flushPromises()
    expect(update).toHaveBeenCalledExactlyOnceWith(second.id, expect.objectContaining({ tags: ['mercy'] }), true)
    expect(notes.list.find(n => n.id === note.id)?.tags).toEqual([])
    await wrapper.get('button.tag').trigger('click')
    notes.flushPending()
    await flushPromises()
    expect(update).toHaveBeenLastCalledWith(second.id, expect.objectContaining({ tags: [] }), true)
    expect(update).toHaveBeenCalledTimes(2)
  })

  it.each(['create', 'delete'] as const)('clears the pending tag when %s changes the selected note', async operation => {
    const { notes, input, update } = await setup()
    await input().setValue('unfinished')
    if (operation === 'create') {
      vi.spyOn(api, 'createNote').mockResolvedValue({ ...note, id: 'created', title: 'New note' })
      await wrapper.get('button.new').trigger('click')
    } else {
      vi.spyOn(api, 'deleteNote').mockResolvedValue(undefined)
      await wrapper.get('button.del').trigger('click')
    }
    await flushPromises()
    const expected = operation === 'create' ? 'created' : second.id
    expect(notes.currentId).toBe(expected)
    expect(input().element.value).toBe('')
    await input().trigger('keydown.enter')
    notes.flushPending()
    await flushPromises()
    expect(update).not.toHaveBeenCalled()
    await input().setValue('fresh')
    await input().trigger('keydown.enter')
    notes.flushPending()
    await flushPromises()
    expect(update).toHaveBeenCalledExactlyOnceWith(expected, expect.objectContaining({ tags: ['fresh'] }), true)
  })
})

describe('journal keyboard selection', () => {
  it.each(['{Enter}', ' '])('selects an untitled failed-save row with %s without losing its draft', async (key) => {
    const user = userEvent.setup()
    const notes = useNotes()
    notes.list = [note, { ...note, id: 'untitled', title: '', body: 'Unsaved draft', tags: ['tag'] }]
    notes.currentId = note.id
    notes.saveErrors.untitled = 'Offline'
    await flushPromises()
    const rows = wrapper.findAll('button.item')
    expect(rows.map((row) => row.attributes('aria-pressed'))).toEqual(['true', 'false'])
    expect(rows[1].text()).toContain('Untitled note')
    expect(rows[1].get('[role="status"]').text()).toContain('Save failed')
    ;(rows[1].element as HTMLElement).focus()
    await user.keyboard(key)
    expect(notes.currentId).toBe('untitled')
    expect(notes.current?.body).toBe('Unsaved draft')
    expect(rows.map((row) => row.attributes('aria-pressed'))).toEqual(['false', 'true'])
    expect(wrapper.find('button.item button').exists()).toBe(false)
  })
})


describe('Journal connection navigation ownership', () => {
  const seed: ConnectionNode = { id: 'seed', module: 'KJV', book: 'John', bookName: 'John', chapter: 1, verseStart: 1, verseEnd: 1, label: 'John 1:1', content: 'Seed', seed: true }
  const target: ConnectionNode = { ...seed, id: 'target', module: 'WEB', chapter: 2, verseStart: 2, verseEnd: 3, label: 'John 2:2–3', content: 'Target', seed: false }
  const other: ConnectionNode = { ...seed, id: 'other', chapter: 3, label: 'John 3:1', seed: false }
  const chapter = (module: string, n: number, nums = [1, 2, 3]): ChapterPayload => ({ module, book: 'John', bookName: 'John', chapter: n, verses: nums.map(v => ({ n: v, text: `Verse ${v}`, notes: [], segments: [], crossReferences: [] })) })
  async function graph() {
    wrapper.unmount()
    const pinia = createPinia()
    setActivePinia(pinia)
    const reader = useReader()
    const books = [{ code: 'John', name: 'John', chapters: 21, section: 'nt' as const }]
    useLibrary().modules = ['KJV', 'WEB'].map(name => ({ ...pathologicalModule, id: name, name, kind: 'scripture', installed: true }))
    reader.$patch({ ready: true, moduleName: 'KJV', book: 'John', chapter: 1, books, data: chapter('KJV', 1), selectedVerse: 1 })
    const notes = useNotes()
    notes.list = [{ ...note, refs: ['John 1:1 · KJV'] }, { ...note, id: 'other-note', title: 'Other note', refs: ['John 1:1 · KJV'] }]
    notes.currentId = note.id
    vi.spyOn(api, 'books').mockResolvedValue(books)
    vi.spyOn(api, 'connections').mockResolvedValue({ nodes: [seed, target, other], edges: [{ source: seed.id, target: target.id, kind: 'cross-reference' }, { source: seed.id, target: other.id, kind: 'cross-reference' }], semanticState: 'ready', warnings: [] })
    const router = createAppRouter(createMemoryHistory())
    await router.push('/journal')
    wrapper = mount(JournalScreen, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { MarkdownEditor: true } } })
    await flushPromises()
    wrapper.getComponent(ConnectionsGraph).vm.$emit('select', target)
    await flushPromises()
    return { reader, router, notes }
  }
  function action(label: string) {
    return wrapper.findAll<HTMLButtonElement>('.detail-actions button').find(button => button.text() === label)!
  }
  it.each(['Read', 'Study'] as const)('opens the exact mapped range once through %s and disables overlapping actions', async screen => {
    const { reader, router } = await graph()
    const pending = deferred<ChapterPayload>()
    const request = vi.spyOn(api, 'chapter').mockReturnValue(pending.promise)
    await action(screen).trigger('click')
    await flushPromises()
    expect(action('Read').element.disabled).toBe(true)
    expect(action('Study').element.disabled).toBe(true)
    await action(screen === 'Read' ? 'Study' : 'Read').trigger('click')
    await flushPromises()
    expect(request).toHaveBeenCalledExactlyOnceWith('WEB', 'John', 2)
    expect(reader.moduleName).toBe('KJV')
    expect(reader.chapter).toBe(1)
    pending.resolve(chapter('WEB', 2))
    await flushPromises()
    expect(router.currentRoute.value.name).toBe(screen.toLowerCase())
    expect(reader.moduleName).toBe('WEB')
    expect(reader.chapter).toBe(2)
    expect(reader.selectedVerses).toEqual([2, 3])
  })

  it('cannot route or commit a delayed passage after leaving Journal', async () => {
    const { reader, router } = await graph()
    const pending = deferred<ChapterPayload>()
    vi.spyOn(api, 'chapter').mockReturnValue(pending.promise)
    await action('Read').trigger('click')
    await flushPromises()
    await router.push('/settings')
    pending.resolve(chapter('WEB', 2))
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('settings')
    expect(reader.moduleName).toBe('KJV')
    expect(reader.loadedPassage?.chapter).toBe(1)
    expect(reader.selectedVerses).toEqual([1])
  })

  it('disowns a pending passage on unmount even before the route changes', async () => {
    const { reader, router } = await graph()
    const pending = deferred<ChapterPayload>()
    vi.spyOn(api, 'chapter').mockReturnValue(pending.promise)
    await action('Study').trigger('click')
    await flushPromises()
    const push = vi.spyOn(router, 'push')
    wrapper.unmount()
    pending.resolve(chapter('WEB', 2))
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
    expect(reader.moduleName).toBe('KJV')
    expect(reader.loadedPassage?.chapter).toBe(1)
  })

  it('cancels a pending passage when the note changes, even if the next graph selects the same node', async () => {
    const { reader, router, notes } = await graph()
    const pending = deferred<ChapterPayload>()
    vi.spyOn(api, 'chapter').mockReturnValue(pending.promise)
    await action('Study').trigger('click')
    await flushPromises()
    notes.select('other-note')
    await flushPromises()
    wrapper.getComponent(ConnectionsGraph).vm.$emit('select', target)
    await flushPromises()
    pending.resolve(chapter('WEB', 2))
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('journal')
    expect(reader.moduleName).toBe('KJV')
    expect(reader.loadedPassage?.chapter).toBe(1)
    expect(action('Read').element.disabled).toBe(false)
  })

  it('lets a newly selected connection open while the cancelled resolution is still pending', async () => {
    const { reader, router } = await graph()
    const pending = deferred<ChapterPayload>()
    const request = vi.spyOn(api, 'chapter').mockReturnValueOnce(pending.promise).mockResolvedValueOnce(chapter('KJV', 3))
    await action('Read').trigger('click')
    await flushPromises()
    wrapper.getComponent(ConnectionsGraph).vm.$emit('select', other)
    await flushPromises()
    expect(action('Study').element.disabled).toBe(false)
    await action('Study').trigger('click')
    await flushPromises()
    expect(request.mock.calls).toEqual([['WEB', 'John', 2], ['KJV', 'John', 3]])
    expect(router.currentRoute.value.name).toBe('study')
    pending.resolve(chapter('WEB', 2))
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('study')
    expect(reader.moduleName).toBe('KJV')
    expect(reader.loadedPassage?.chapter).toBe(3)
  })

  it.each(['missing range', 'failure'] as const)('keeps the previous passage and reports an unavailable connection (%s)', async outcome => {
    const { reader, router } = await graph()
    const request = vi.spyOn(api, 'chapter')
    if (outcome === 'failure') request.mockRejectedValue(new Error('offline'))
    else request.mockResolvedValue(chapter('WEB', 2, [2]))
    await action('Read').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('journal')
    expect(reader.moduleName).toBe('KJV')
    expect(reader.loadedPassage?.chapter).toBe(1)
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not open John 2:2–3')
    expect(action('Read').element.disabled).toBe(false)
  })
})
