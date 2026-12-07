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
