// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory } from 'vue-router'
import userEvent from '@testing-library/user-event'
import { getByRole } from '@testing-library/dom'
import type { CrossReferenceMapPayload } from '@machaira/scripture'
import { api } from '../services/api'
import { useLibrary } from '../stores/library'
import { useReader } from '../stores/reader'
import { useSemanticIndex } from '../stores/semanticIndex'
import { createAppRouter } from '../router'
import MapScreen from './MapScreen.vue'
import { pathologicalModule } from '../test/fixtures/moduleInfo'
import CrossReferenceMapCanvas from '../components/CrossReferenceMapCanvas.vue'

// Real dataset row from the bundled OpenBible snapshot, not production fallback data.
const graph: CrossReferenceMapPayload = {
  nodes: [{ id: 'Gen', book: 'Gen', label: 'Genesis', chapter: null, verse: null }, { id: 'Rev', book: 'Rev', label: 'Revelation', chapter: null, verse: null }],
  edges: [{ source: 'Gen', target: 'Rev', count: 82, sample: { source: 'Gen.1.1', target: 'Rev.14.7' } }], totalLinks: 344799, matchedLinks: 344799
}
let wrapper: VueWrapper | undefined
beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(api, 'crossReferenceMap').mockResolvedValue(graph)
})
afterEach(() => { wrapper?.unmount(); wrapper = undefined; vi.restoreAllMocks(); document.body.innerHTML = '' })
async function render(installed = true) {
  const library = useLibrary()
  if (installed) library.modules = [{ name: 'KJV', kind: 'scripture', installed: true } as typeof library.modules[number]]
  useReader().moduleName = installed ? 'KJV' : ''
  const router = createAppRouter(createMemoryHistory())
  await router.push('/map')
  wrapper = mount(MapScreen, { attachTo: document.body, global: { plugins: [router], stubs: { CrossReferenceMapCanvas: true } } })
  await flushPromises()
  return { router, wrapper }
}
function button(label: string) { return [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === label)! }

describe('cross-reference map failure paths and keyboard alternative', () => {
  it('uses a friendly translation label even when the catalog has no abbreviation or description', async () => {
    const { wrapper } = await render()
    useLibrary().modules = [{ ...pathologicalModule, name: 'enggnv1599eb', installed: true, abbreviation: '', description: '' }]
    await flushPromises()
    const option = wrapper.get('#map-translation option')
    expect(option.text()).toBe('Geneva 1599')
    expect(option.attributes('value')).toBe('enggnv1599eb')
  })

  it('shows the full map without an index or Bible and disables unavailable actions', async () => {
    const similarity = vi.spyOn(api, 'mapSimilarity')
    const { wrapper } = await render(false)
    expect(wrapper.text()).toContain('344,799')
    expect(wrapper.text()).toContain('Install a Bible in Library')
    expect(wrapper.get('input[type=checkbox]').attributes('disabled')).toBeDefined()
    expect(similarity).not.toHaveBeenCalled()
    button('Show accessible list').click()
    await flushPromises()
    expect(button('Revelation 14:7').disabled).toBe(true)
  })

  it('keeps an explicit installed choice and falls back when that choice is removed', async () => {
    const { wrapper } = await render()
    const library = useLibrary()
    const kjv = { ...pathologicalModule, name: 'KJV', installed: true }
    const web = { ...kjv, name: 'WEB' }, geneva = { ...kjv, name: 'Geneva1599' }
    library.modules = [kjv, web, geneva]
    await flushPromises()
    const picker = wrapper.get<HTMLSelectElement>('#map-translation')
    await picker.setValue('WEB')
    library.modules = [web, geneva]
    await flushPromises()
    expect(picker.element.value).toBe('WEB')
    library.modules = [geneva]
    await flushPromises()
    expect(picker.element.value).toBe('Geneva1599')
    const resolve = vi.spyOn(api, 'resolveMapReference').mockResolvedValue({ target: null })
    button('Show accessible list').click()
    await flushPromises()
    button('Revelation 14:7').click()
    await flushPromises()
    expect(resolve).toHaveBeenCalledExactlyOnceWith('Geneva1599', 'Rev.14.7')
  })

  it('releases pending navigation to a removed selection when another Bible is available', async () => {
    const { wrapper, router } = await render()
    const library = useLibrary()
    const web = { ...pathologicalModule, name: 'WEB', installed: true }
    library.modules.push(web)
    await flushPromises()
    let finish!: (value: Awaited<ReturnType<typeof api.resolveMapReference>>) => void
    const resolve = vi.spyOn(api, 'resolveMapReference').mockReturnValueOnce(new Promise(done => { finish = done })).mockResolvedValueOnce({ target: { book: 'Rev', chapter: 14, verseStart: 7, verseEnd: 7 } })
    button('Show accessible list').click()
    await flushPromises()
    button('Revelation 14:7').click()
    await flushPromises()
    library.modules = [web]
    await flushPromises()
    expect(wrapper.get<HTMLSelectElement>('#map-translation').element.value).toBe('WEB')
    expect(button('Revelation 14:7').disabled).toBe(false)
    button('Revelation 14:7').click()
    await flushPromises()
    expect(resolve.mock.calls).toEqual([['KJV', 'Rev.14.7'], ['WEB', 'Rev.14.7']])
    expect(router.currentRoute.value.path).toBe('/read/WEB/Rev/14/7')
    finish({ target: { book: 'Gen', chapter: 1, verseStart: 1, verseEnd: 1 } })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/read/WEB/Rev/14/7')
  })

  it('selects the first installed Bible without remounting or requiring a picker gesture', async () => {
    const { wrapper } = await render(false)
    button('Show accessible list').click()
    await flushPromises()
    expect(button('Revelation 14:7').disabled).toBe(true)
    useLibrary().modules = [{ ...pathologicalModule, name: 'KJV', installed: true }]
    await flushPromises()
    const picker = wrapper.get<HTMLSelectElement>('#map-translation')
    expect(picker.element.value).toBe('KJV')
    expect(picker.element.disabled).toBe(false)
    expect(button('Revelation 14:7').disabled).toBe(false)
    const resolve = vi.spyOn(api, 'resolveMapReference').mockResolvedValue({ target: null })
    button('Revelation 14:7').click()
    await flushPromises()
    expect(resolve).toHaveBeenCalledExactlyOnceWith('KJV', 'Rev.14.7')
  })

  it('disables list and canvas actions, aborts similarity and ignores pending passage resolution when the last Bible is removed', async () => {
    useSemanticIndex().status = { state: 'ready', modules: ['KJV'], chunkCount: 3, model: 'local', updatedAt: 1, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null }
    let finishSimilarity!: (value: Awaited<ReturnType<typeof api.mapSimilarity>>) => void
    const similarity = vi.spyOn(api, 'mapSimilarity').mockReturnValue(new Promise(resolve => { finishSimilarity = resolve }))
    const { router, wrapper } = await render()
    let finish!: (value: Awaited<ReturnType<typeof api.resolveMapReference>>) => void
    const resolve = vi.spyOn(api, 'resolveMapReference').mockReturnValueOnce(new Promise(done => { finish = done }))
    button('Show accessible list').click()
    await flushPromises()
    button('Revelation 14:7').click()
    await flushPromises()
    expect(resolve).toHaveBeenCalledExactlyOnceWith('KJV', 'Rev.14.7')
    useLibrary().modules = []
    await flushPromises()
    expect(wrapper.get<HTMLSelectElement>('#map-translation').element.value).toBe('')
    expect(wrapper.get<HTMLSelectElement>('#map-translation').element.disabled).toBe(true)
    expect(button('Genesis 1:1').disabled).toBe(true)
    expect(button('Revelation 14:7').disabled).toBe(true)
    expect(similarity.mock.calls[0]![2]?.aborted).toBe(true)
    finishSimilarity({ state: 'ready', distances: [0.5] })
    finish({ target: { book: 'Rev', chapter: 14, verseStart: 7, verseEnd: 7 } })
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('map')
    expect(wrapper.get('input[type=checkbox]').attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('.link-list li')).toHaveLength(1)
    button('Show arc diagram').click()
    await flushPromises()
    const canvas = wrapper.getComponent(CrossReferenceMapCanvas)
    expect(canvas.props('canOpen')).toBe(false)
    canvas.vm.$emit('open', graph.edges[0])
    await flushPromises()
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(similarity).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('344,799')
    // Canonical drill-down remains available independent of a Bible.
    canvas.vm.$emit('select', graph.nodes[0])
    await flushPromises()
    expect(api.crossReferenceMap).toHaveBeenLastCalledWith({ book: 'Gen' }, expect.any(AbortSignal))
  })

  it('reports initial failures, retries, and ignores out-of-order or unmounted responses', async () => {
    vi.mocked(api.crossReferenceMap).mockRejectedValueOnce(new Error('disk offline'))
    const { wrapper } = await render()
    expect(wrapper.get('[role=alert]').text()).toContain('Could not load')
    await wrapper.get('[role=alert] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('344,799')
    let resolve!: (value: CrossReferenceMapPayload) => void
    vi.mocked(api.crossReferenceMap).mockReturnValueOnce(new Promise((done) => { resolve = done }))
    await wrapper.findAll('select')[0].setValue('Gen')
    await wrapper.findAll('select')[0].setValue('Rev')
    await flushPromises()
    resolve({ ...graph, totalLinks: 1 })
    await flushPromises()
    expect(wrapper.text()).toContain('344,799')
    expect(wrapper.text()).not.toContain('1 / 1 links')
    wrapper.unmount()
  })

  it('zooms book to chapter to verse using native select controls and keeps page size bounded', async () => {
    const { wrapper } = await render()
    vi.mocked(api.crossReferenceMap).mockResolvedValueOnce({ ...graph, nodes: [
      { id: 'Gen.1', book: 'Gen', chapter: 1, verse: null, label: 'Genesis 1' },
      { id: 'Gen.2', book: 'Gen', chapter: 2, verse: null, label: 'Genesis 2' }, graph.nodes[1]
    ] })
    const user = userEvent.setup()
    await user.selectOptions(getByRole(document.body, 'combobox', { name: 'Book' }), 'Gen')
    await flushPromises()
    expect(wrapper.findAll('select')[1].attributes('disabled')).toBeUndefined()
    await user.selectOptions(getByRole(document.body, 'combobox', { name: 'Chapter' }), '2')
    await flushPromises()
    expect(api.crossReferenceMap).toHaveBeenLastCalledWith({ book: 'Gen', chapter: 2 }, expect.any(AbortSignal))
    button('Show accessible list').click()
    await flushPromises()
    expect(wrapper.findAll('.link-list li')).toHaveLength(1)
    expect(button('Previous').disabled).toBe(true)
    expect(button('Next').disabled).toBe(true)
  })

  it('drills down from axis labels, opens verse nodes, and ignores stale nodes after a load failure', async () => {
    const { wrapper, router } = await render()
    const chapterNode = { id: 'Gen.1', book: 'Gen', chapter: 1, verse: null, label: 'Genesis 1' }
    const verseNode = { ...chapterNode, id: 'Gen.1.1', verse: 1, label: 'Genesis 1:1' }
    const canvas = () => wrapper.getComponent(CrossReferenceMapCanvas)
    vi.mocked(api.crossReferenceMap).mockResolvedValueOnce({ ...graph, nodes: [chapterNode, graph.nodes[1]] })
    canvas().vm.$emit('select', graph.nodes[0])
    await flushPromises()
    expect(api.crossReferenceMap).toHaveBeenLastCalledWith({ book: 'Gen' }, expect.any(AbortSignal))
    vi.mocked(api.crossReferenceMap).mockResolvedValueOnce({ ...graph, nodes: [verseNode, graph.nodes[1]] })
    canvas().vm.$emit('select', chapterNode)
    await flushPromises()
    expect(api.crossReferenceMap).toHaveBeenLastCalledWith({ book: 'Gen', chapter: 1 }, expect.any(AbortSignal))
    vi.spyOn(api, 'resolveMapReference').mockResolvedValue({ target: null })
    canvas().vm.$emit('select', verseNode)
    await flushPromises()
    expect(api.resolveMapReference).toHaveBeenCalledWith('KJV', 'Gen.1.1')
    expect(wrapper.get('[role=alert]').text()).toContain('unavailable')
    expect(router.currentRoute.value.name).toBe('map')
    const previous = canvas().vm
    vi.mocked(api.crossReferenceMap).mockRejectedValueOnce(new Error('offline'))
    canvas().vm.$emit('select', graph.nodes[1])
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('Could not load')
    const calls = vi.mocked(api.crossReferenceMap).mock.calls.length
    previous.$emit('select', chapterNode)
    await flushPromises()
    expect(api.crossReferenceMap).toHaveBeenCalledTimes(calls)
  })

  it('opens a mapped passage in Read with Enter, and reports missing verses and resolver failures', async () => {
    const { router, wrapper } = await render()
    const resolve = vi.spyOn(api, 'resolveMapReference').mockResolvedValueOnce({ target: null }).mockRejectedValueOnce(new Error('offline'))
    button('Show accessible list').click()
    await flushPromises()
    const target = button('Revelation 14:7')
    const user = userEvent.setup()
    target.focus()
    await user.keyboard('{Enter}')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('unavailable in the selected translation')
    expect(router.currentRoute.value.name).toBe('map')
    await user.keyboard('{Enter}')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('Could not open')
    resolve.mockResolvedValueOnce({ target: { book: 'Rev', chapter: 14, verseStart: 7, verseEnd: 7 } })
    await user.keyboard('{Enter}')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/read/KJV/Rev/14/7')
    expect(resolve).toHaveBeenCalledWith('KJV', 'Rev.14.7')
  })

  it('discards a passage resolution after the view changes or is unmounted', async () => {
    const { router, wrapper } = await render()
    let finish!: (value: { target: { book: string; chapter: number; verseStart: number; verseEnd: number } }) => void
    vi.spyOn(api, 'resolveMapReference').mockImplementation(() => new Promise((done) => { finish = done }))
    button('Show accessible list').click()
    await flushPromises()
    button('Revelation 14:7').click()
    await flushPromises()
    await wrapper.findAll('select')[0].setValue('Gen')
    finish({ target: { book: 'Rev', chapter: 14, verseStart: 7, verseEnd: 7 } })
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('map')
    const push = vi.spyOn(router, 'push')
    button('Revelation 14:7').click()
    await flushPromises()
    wrapper.unmount()
    finish({ target: { book: 'Rev', chapter: 14, verseStart: 7, verseEnd: 7 } })
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
  })

  it('disables similarity after index failure and never hides curated arcs because of a failed optional request', async () => {
    useSemanticIndex().status = { state: 'ready', modules: ['KJV'], chunkCount: 3, model: 'local', updatedAt: 1, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null }
    vi.spyOn(api, 'mapSimilarity').mockRejectedValue(new Error('index unavailable'))
    const { wrapper } = await render()
    expect(wrapper.text()).toContain('Similarity unavailable')
    expect(wrapper.get('input[type=checkbox]').attributes('disabled')).toBeDefined()
    button('Show accessible list').click()
    await flushPromises()
    expect(wrapper.findAll('.link-list li')).toHaveLength(1)
  })

  it('distinguishes missing and zero L2 distances in similarity previews', async () => {
    useSemanticIndex().status = { state: 'ready', modules: ['KJV'], chunkCount: 3, model: 'local', updatedAt: 1, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null }
    vi.spyOn(api, 'mapSimilarity').mockResolvedValue({ state: 'ready', distances: [0] })
    const { wrapper } = await render()
    const preview = async (distance: number | null) => {
      wrapper.getComponent(CrossReferenceMapCanvas).vm.$emit('preview', { edge: graph.edges[0], distance })
      await flushPromises()
      return wrapper.get('.hover-detail').text()
    }
    expect(await preview(null)).not.toContain('L2 distance')
    await wrapper.get('input[type=checkbox]').setValue(true)
    expect(await preview(0)).toContain('L2 distance 0.00')
    expect(await preview(null)).toMatch(/no (stored )?L2 distance|L2 distance (unavailable|not stored)/i)
  })

  it('filters only scored links and restores the complete list when similarity is turned off', async () => {
    useSemanticIndex().status = { state: 'ready', modules: ['KJV'], chunkCount: 3, model: 'local', updatedAt: 1, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null }
    vi.spyOn(api, 'mapSimilarity').mockResolvedValue({ state: 'ready', distances: [0.5] })
    const { wrapper } = await render()
    await wrapper.get('input[type=checkbox]').setValue(true)
    button('Show accessible list').click()
    await flushPromises()
    await wrapper.get('input[type=range]').setValue('0')
    expect(wrapper.text()).toContain('No connections match')
    await wrapper.get('input[type=checkbox]').setValue(false)
    expect(wrapper.findAll('.link-list li')).toHaveLength(1)
  })
})
