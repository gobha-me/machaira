import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { api } from '../services/api'
import { deferred } from '../test/fixtures/deferred'
import { pathologicalModule } from '../test/fixtures/moduleInfo'
import { catalogSearchText, useLibrary } from './library'

describe('Library catalog discovery', () => {
  it('adds both canon aliases to every audited Deuterocanon module', () => {
    const text = catalogSearchText({
      ...pathologicalModule,
      name: 'OpaqueModuleCode',
      description: 'An edition whose repository metadata has no canon keyword',
      about: undefined,
      tradition: undefined
    })
    expect(text).toContain('apocrypha')
    expect(text).toContain('deuterocanon')
    expect(text).toContain('tob')
  })
})

describe('Library uninstall in-flight guard', () => {
  function setup() {
    setActivePinia(createPinia())
    const library = useLibrary()
    const catalog = vi.spyOn(api, 'catalog').mockResolvedValue({
      modules: [],
      diagnostics: { refreshedAt: 0, usedCachedCatalog: false, repositories: [] }
    })
    vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
    return { library, catalog }
  }

  afterEach(() => vi.restoreAllMocks())

  it('drops repeat calls by module name without clearing errors or reloading, but allows another module', async () => {
    const { library, catalog } = setup()
    const web = deferred<void>()
    const kjv = deferred<void>()
    const uninstall = vi.spyOn(api, 'uninstall')
      .mockImplementation((name) => name === 'WEB' ? web.promise : kjv.promise)

    expect(library.removing.size).toBe(0)
    const first = library.uninstall('WEB')
    expect(library.removing.has('WEB')).toBe(true)
    expect(library.removing.has('KJV')).toBe(false)

    library.error = 'A source refresh failed'
    const repeat = library.uninstall('WEB')
    expect(uninstall).toHaveBeenCalledExactlyOnceWith('WEB')
    await repeat
    expect(library.error).toBe('A source refresh failed')
    expect(catalog).not.toHaveBeenCalled()

    const other = library.uninstall('KJV')
    expect(uninstall.mock.calls).toEqual([['WEB'], ['KJV']])
    expect(library.removing).toEqual(new Set(['WEB', 'KJV']))

    web.resolve(undefined)
    await first
    expect(library.removing).toEqual(new Set(['KJV']))
    expect(catalog).toHaveBeenCalledTimes(1)
    expect(uninstall.mock.calls).toEqual([['WEB'], ['KJV']])

    kjv.resolve(undefined)
    await other
    expect(library.removing.size).toBe(0)
    expect(catalog).toHaveBeenCalledTimes(2)
    expect(uninstall.mock.calls).toEqual([['WEB'], ['KJV']])
  })

  it('clears pending after rejection and permits a new attempt for the same module', async () => {
    const { library, catalog } = setup()
    const first = deferred<void>()
    const retry = deferred<void>()
    const uninstall = vi.spyOn(api, 'uninstall')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise)

    const attempt = library.uninstall('WEB')
    expect(library.removing.has('WEB')).toBe(true)
    expect(uninstall).toHaveBeenCalledExactlyOnceWith('WEB')
    const failure = new Error('Uninstall failed')
    const rejected = expect(attempt).rejects.toBe(failure)
    first.reject(failure)
    await rejected

    expect(library.removing.has('WEB')).toBe(false)
    expect(catalog).not.toHaveBeenCalled()

    const second = library.uninstall('WEB')
    expect(library.removing.has('WEB')).toBe(true)
    expect(uninstall.mock.calls).toEqual([['WEB'], ['WEB']])
    retry.resolve(undefined)
    await second
    expect(library.removing.has('WEB')).toBe(false)
    expect(catalog).toHaveBeenCalledTimes(1)
    expect(uninstall).toHaveBeenCalledTimes(2)
  })
})

describe('Library catalog reload ownership', () => {
  function setup() {
    setActivePinia(createPinia())
    const library = useLibrary()
    const snapshot = (installed: boolean, refreshedAt: number) => ({
      modules: [{ ...pathologicalModule, installed }], diagnostics: { refreshedAt, usedCachedCatalog: false, repositories: [] }
    })
    const first = deferred<ReturnType<typeof snapshot>>()
    const second = deferred<ReturnType<typeof snapshot>>()
    const catalog = vi.spyOn(api, 'catalog').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const preferences = vi.spyOn(api, 'corpusPreferences').mockResolvedValueOnce({ old: true }).mockResolvedValueOnce({ latest: true })
    return { library, snapshot, first, second, catalog, preferences }
  }
  afterEach(() => vi.restoreAllMocks())

  it.each(['success', 'failure'] as const)('ignores an obsolete %s while a newer reload is pending', async (result) => {
    const { library, snapshot, first, second } = setup()
    const older = library.load(true)
    const newer = library.load(true, false)
    if (result === 'success') first.resolve(snapshot(false, 1))
    else first.reject(new Error('Obsolete repository error'))
    await Promise.resolve()
    await Promise.resolve()
    expect(library.loading).toBe(true)
    expect(library.error).toBeNull()
    expect(library.loaded).toBe(false)
    second.resolve(snapshot(true, 2))
    expect(await newer).toBe(true)
    expect(await older).toBe(true)
    expect(library.installedCount).toBe(1)
    expect(library.preferences).toEqual({ latest: true })
    expect(library.refreshedAt).toBe(2)
    expect(library.loading).toBe(false)
  })

  it('joins the applicable initial load and follows a chain of superseding forced loads', async () => {
    const { library, snapshot, first, second, catalog, preferences } = setup()
    const third = deferred<ReturnType<typeof snapshot>>()
    catalog.mockReturnValueOnce(third.promise)
    preferences.mockResolvedValueOnce({ newest: true })
    const older = library.load()
    const joined = library.load()
    expect(catalog).toHaveBeenCalledTimes(1)
    const middle = library.load(true)
    const latest = library.load(true, false)
    first.resolve(snapshot(false, 1))
    second.reject(new Error('obsolete middle failure'))
    await Promise.resolve()
    expect(library.loading).toBe(true)
    third.resolve(snapshot(true, 3))
    expect(await Promise.all([older, joined, middle, latest])).toEqual([true, true, true, true])
    expect(library.installedCount).toBe(1)
    expect(library.refreshedAt).toBe(3)
    expect(library.preferences).toEqual({ newest: true })
    expect(library.error).toBeNull()
    expect(library.loading).toBe(false)
  })

  it('does not overwrite current success with obsolete failure', async () => {
    const { library, snapshot, first, second } = setup()
    const older = library.load(true)
    const newer = library.load(true, false)
    second.resolve(snapshot(true, 2))
    expect(await newer).toBe(true)
    first.reject(new Error('Obsolete failure'))
    expect(await older).toBe(true)
    expect(library.error).toBeNull()
    expect(library.installedCount).toBe(1)
    expect(library.preferences).toEqual({ latest: true })
  })

  it('keeps the applicable post-install refresh error when an obsolete successful reload settles', async () => {
    const { library, first, second, snapshot, catalog } = setup()
    const a = { ...pathologicalModule, installed: false }
    const b = { ...a, id: 'Other:source', name: 'OtherSource' }
    library.modules = [a, b]
    const installA = deferred<void>(), installB = deferred<void>()
    vi.spyOn(api, 'install').mockReturnValueOnce(installA.promise).mockReturnValueOnce(installB.promise)
    const older = library.install(a), newer = library.install(b)
    installA.resolve()
    await vi.waitFor(() => expect(catalog).toHaveBeenCalledTimes(1))
    installB.resolve()
    await vi.waitFor(() => expect(catalog).toHaveBeenCalledTimes(2))
    second.reject(new Error('Current catalog error'))
    await newer
    const currentError = library.error
    expect(currentError).toBe(`Installed ${b.name}, but the catalog refresh failed: Current catalog error`)
    first.resolve(snapshot(true, 1))
    await older
    expect(library.error).toBe(currentError)
    expect(library.installIssues[a.id]).toEqual({ message: `Installed ${a.name}, but the catalog refresh failed: Current catalog error`, refreshRequired: true })
    expect(library.installIssues[b.id]?.refreshRequired).toBe(true)
    expect(library.loading).toBe(false)
  })

  it('does not overwrite current failure or cached catalog with obsolete success', async () => {
    const { library, snapshot, first, second } = setup()
    library.modules = snapshot(true, 0).modules
    library.loaded = true
    const older = library.load(true)
    const newer = library.load(true, false)
    second.reject(new Error('Current repository error'))
    expect(await newer).toBe(false)
    first.resolve(snapshot(false, 1))
    expect(await older).toBe(false)
    expect(library.error).toBe('Current repository error')
    expect(library.installedCount).toBe(1)
    expect(library.loading).toBe(false)
  })
})


it('drops personal catalog fields and ignores delayed visibility changes after account switch', async () => {
  setActivePinia(createPinia())
  const library = useLibrary()
  const module = { ...pathologicalModule, installed: true, kind: 'scripture' as const, visible: false,
    references: { visibleAccounts: 1, memberPins: 0, adminPinned: false, total: 1 } }
  library.modules = [module]
  library.loaded = true
  let complete!: (value: { visible: boolean }) => void
  vi.spyOn(api, 'setTranslationVisibility').mockReturnValue(new Promise(resolve => { complete = resolve }))
  const catalog = vi.spyOn(api, 'catalog')
  try {
    const inFlight = library.setTranslationVisibility(module.name, true)
    expect(library.changingVisibility.has(module.name)).toBe(true)
    library.resetPersonalData()
    expect(library.modules[0]).not.toHaveProperty('visible')
    expect(library.modules[0]).not.toHaveProperty('references')
    expect(library.changingVisibility.size).toBe(0)
    complete({ visible: true })
    await inFlight
    expect(catalog).not.toHaveBeenCalled()
    expect(library.modules[0]).not.toHaveProperty('visible')
  } finally { vi.restoreAllMocks() }
})
