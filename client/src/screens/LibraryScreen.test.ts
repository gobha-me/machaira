// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { within } from '@testing-library/dom'
import userEvent from '@testing-library/user-event'
import { nextTick } from 'vue'
import LibraryScreen from './LibraryScreen.vue'
import { useAuth } from '../stores/auth'
import { useLibrary } from '../stores/library'
import { ApiError, api, type TtsCacheUsage, type UserRole } from '../services/api'
import { pathologicalModule } from '../test/fixtures/moduleInfo'
import { deferred } from '../test/fixtures/deferred'

function setLibraryRole(role: UserRole | 'signed-out'): void {
  const auth = useAuth()
  auth.state = role === 'signed-out' ? 'anonymous' : 'authenticated'
  auth.user = role === 'signed-out' ? null : {
    id: 'library-user', username: 'Library user', role, mustChangePassword: false, setupCompleted: true
  }
}

const cacheUsage: TtsCacheUsage = {
  enabled: false, totalBytes: 1_234_567,
  voices: [{ voice: 'Fixture voice', bytes: 1_234_567 }],
  translations: [{
    module: pathologicalModule.name, bytes: 1_234_567, reclaimableBytes: 1_234_567,
    voices: [{ voice: 'Fixture voice', bytes: 1_234_567 }]
  }]
}
const uninstallTitle = `Uninstall ${pathologicalModule.name} for everyone?`
const uninstallDescription = "Every account loses access until it's installed again."

let wrapper: VueWrapper
beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(api, 'ttsCacheUsage').mockResolvedValue({ enabled: false, totalBytes: 0, voices: [], translations: [] })
  const pinia = createPinia()
  setActivePinia(pinia)
  setLibraryRole('admin')
  const library = useLibrary()
  library.loaded = true
  library.modules = [{ ...pathologicalModule, installed: true, aiEligibility: 'public-domain' }]
  wrapper = mount(LibraryScreen, { attachTo: document.body, global: { plugins: [pinia] } })
})
afterEach(() => {
  vi.unstubAllGlobals()
  wrapper.unmount()
  document.body.innerHTML = ''
})

describe('library removal permissions', () => {
  const roles = ['admin', 'member', 'signed-out'] as const

  it.each(roles)('shows Remove for an installed translation according to the %s role', async (role) => {
    setLibraryRole(role)
    await nextTick()
    const row = within(wrapper.get('article').element)
    const rowRemove = row.queryByRole('button', { name: 'Remove' })
    expect(Boolean(rowRemove)).toBe(role === 'admin')
    expect(row.queryByRole('button', { name: 'Install' })).toBeNull()

    await userEvent.click(row.getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: pathologicalModule.description }))
    const drawerRemove = dialog.queryByRole('button', { name: 'Remove' })
    expect(Boolean(drawerRemove)).toBe(role === 'admin')
    expect(dialog.queryByRole('button', { name: /^Install from / })).toBeNull()
    expect(api.ttsCacheUsage).not.toHaveBeenCalled()
  })

  it.each(['member', 'admin'] as const)('hides and re-shows a %s translation without reading the cache', async (role) => {
    setLibraryRole(role)
    const library = useLibrary()
    let visible = true
    const module = { ...pathologicalModule, installed: true, kind: 'scripture' as const, visible }
    library.modules = [module]
    const uninstall = vi.spyOn(api, 'uninstall')
    const setVisibility = vi.spyOn(api, 'setTranslationVisibility').mockImplementation(async (_name, value) => {
      visible = value
      return { visible }
    })
    vi.spyOn(api, 'catalog').mockImplementation(async () => ({
      modules: [{ ...module, visible }], diagnostics: { refreshedAt: 1, usedCachedCatalog: false, repositories: [] }
    }))
    vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
    await nextTick()
    const row = within(wrapper.get('article').element)
    expect(library.installedBibles.map(item => item.name)).toEqual([module.name])
    await userEvent.click(row.getByRole('button', { name: role === 'admin' ? 'Hide from my library' : 'Remove' }))
    await flushPromises()
    expect(setVisibility).toHaveBeenCalledExactlyOnceWith(module.name, false)
    expect(uninstall).not.toHaveBeenCalled()
    expect(library.installedBibles).toEqual([])
    expect(library.installedCount).toBe(1)
    expect(row.getByText('Hidden from your reader')).toBeDefined()
    await userEvent.click(row.getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: module.description }))
    await userEvent.click(dialog.getByRole('button', { name: 'Add' }))
    await flushPromises()
    expect(setVisibility).toHaveBeenLastCalledWith(module.name, true)
    expect(library.installedBibles.map(item => item.name)).toEqual([module.name])
    expect(uninstall).not.toHaveBeenCalled()
    expect(api.ttsCacheUsage).not.toHaveBeenCalled()
  })

  it('shows counts and pin controls only to admins', async () => {
    const library = useLibrary()
    const references = { visibleAccounts: 2, memberPins: 1, adminPinned: false, total: 3 }
    const module = { ...pathologicalModule, installed: true, kind: 'scripture' as const, visible: true, references }
    library.modules = [module]
    const pin = vi.spyOn(api, 'setTranslationPin').mockResolvedValue({ visible: true,
      references: { ...references, adminPinned: true, total: 4 } })
    vi.spyOn(api, 'catalog').mockResolvedValue({
      modules: [{ ...module, references: { ...references, adminPinned: true, total: 4 } }],
      diagnostics: { refreshedAt: 1, usedCachedCatalog: false, repositories: [] }
    })
    vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
    await nextTick()
    const row = within(wrapper.get('article').element)
    await userEvent.click(row.getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: module.description }))
    expect(dialog.getByText('3 references')).toBeDefined()
    await userEvent.click(dialog.getByRole('button', { name: 'Pin translation' }))
    await flushPromises()
    expect(pin).toHaveBeenCalledExactlyOnceWith(module.name, true)
    expect(dialog.getByText('4 references')).toBeDefined()
    setLibraryRole('member')
    await nextTick()
    expect(dialog.queryByText('4 references')).toBeNull()
    expect(dialog.queryByRole('button', { name: 'Unpin translation' })).toBeNull()
  })

  it.each(roles)('offers Install for an available translation for the %s role', async (role) => {
    setLibraryRole(role)
    useLibrary().modules = [pathologicalModule]
    await nextTick()
    const row = within(wrapper.get('article').element)
    expect(row.getByRole<HTMLButtonElement>('button', { name: 'Install' }).disabled).toBe(false)
    expect(row.queryByRole('button', { name: 'Remove' })).toBeNull()

    await userEvent.click(row.getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: pathologicalModule.description }))
    const install = dialog.getByRole<HTMLButtonElement>('button', { name: `Install from ${pathologicalModule.repository}` })
    expect(install.disabled).toBe(false)
    expect(dialog.queryByRole('button', { name: 'Remove' })).toBeNull()
  })

  it('keeps the details drawer open and announces the administrator requirement after a 403', async () => {
    vi.mocked(api.ttsCacheUsage).mockResolvedValueOnce(cacheUsage)
    const uninstall = vi.spyOn(api, 'uninstall')
      .mockRejectedValueOnce(new ApiError(403, { error: 'Administrator access required' }))
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Details' }))
    const dialog = page.getByRole('dialog', { name: pathologicalModule.description })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await flushPromises()
    const confirmation = page.getByRole('dialog', { name: uninstallTitle })
    await userEvent.click(within(confirmation).getByRole('button', { name: 'Uninstall' }))
    await flushPromises()

    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 1_234_567)
    expect(page.getByRole('dialog', { name: pathologicalModule.description })).toBe(dialog)
    expect(within(dialog).getByRole('alert').textContent?.trim()).toBe('Only an administrator can remove translations.')
  })

  it.each([
    [404, 'This translation is no longer installed.'],
    [500, 'Could not remove this translation. Please try again.']
  ] as const)('announces an uninstall error in plain words (%s)', async (status, message) => {
    const uninstall = vi.spyOn(api, 'uninstall').mockRejectedValue(new ApiError(status, { error: 'Fixture error' }))
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Details' }))
    const dialog = page.getByRole('dialog', { name: pathologicalModule.description })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 0)
    expect(within(dialog).getByRole('alert').textContent?.trim()).toBe(message)
    expect(page.getByRole('dialog')).toBe(dialog)

    await userEvent.click(within(dialog).getByRole('button', { name: 'Close details' }))
    await userEvent.click(page.getByRole('button', { name: 'Remove' }))
    await flushPromises()
    expect(page.getByRole('alert').textContent?.trim()).toBe(message)
  })

  it.each(['row', 'details'])('confirms cached audio removal from the %s and offers Install after success', async (entry) => {
    vi.mocked(api.ttsCacheUsage).mockResolvedValueOnce(cacheUsage)
    const uninstall = vi.spyOn(api, 'uninstall').mockResolvedValueOnce(undefined)
    vi.spyOn(api, 'catalog').mockResolvedValueOnce({
      modules: [pathologicalModule],
      diagnostics: { refreshedAt: 0, usedCachedCatalog: false, repositories: [] }
    })
    vi.spyOn(api, 'corpusPreferences').mockResolvedValueOnce({})
    const page = within(document.body)
    if (entry === 'details') await userEvent.click(page.getByRole('button', { name: 'Details' }))
    const source = entry === 'details' ? within(page.getByRole('dialog', { name: pathologicalModule.description })) : page

    await userEvent.click(source.getByRole('button', { name: 'Remove' }))
    await flushPromises()
    expect(api.ttsCacheUsage).toHaveBeenCalledTimes(1)
    expect(uninstall).not.toHaveBeenCalled()
    const confirmation = page.getByRole('dialog', {
      name: uninstallTitle,
      description: `${uninstallDescription} Its cached audio (1.23 MB) will also be removed.`
    })
    await userEvent.click(within(confirmation).getByRole('button', { name: 'Uninstall' }))
    await flushPromises()

    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 1_234_567)
    expect(page.queryByRole('dialog')).toBeNull()
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Install' }).disabled).toBe(false)
  })
})

describe('Library cached audio confirmation', () => {
  it.each([
    { entry: 'row', lateUsage: cacheUsage },
    { entry: 'details', lateUsage: { ...cacheUsage, translations: [] } }
  ])('allows removal from the $entry after a stalled cache lookup', async ({ entry, lateUsage }) => {
    vi.mocked(api.ttsCacheUsage).mockRestore()
    const initialRead = deferred<Response>()
    const retryRead = deferred<Response>()
    const fetchMock = vi.fn<typeof fetch>()
      .mockReturnValueOnce(initialRead.promise)
      .mockReturnValueOnce(retryRead.promise)
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(api, 'catalog').mockResolvedValueOnce({
      modules: [pathologicalModule],
      diagnostics: { refreshedAt: 0, usedCachedCatalog: false, repositories: [] }
    })
    vi.spyOn(api, 'corpusPreferences').mockResolvedValueOnce({})
    const page = within(document.body)
    if (entry === 'details') await userEvent.click(page.getByRole('button', { name: 'Details' }))
    const source = entry === 'details' ? within(page.getByRole('dialog', { name: pathologicalModule.description })) : page
    const opener = source.getByRole('button', { name: 'Remove' })
    const dialog = { name: uninstallTitle, description: `${uninstallDescription} Its cached audio will also be removed.` }

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      await user.click(opener)
      await user.click(opener)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledWith('/api/tts/cache', {
        credentials: 'same-origin', signal: expect.any(AbortSignal)
      })
      await vi.advanceTimersByTimeAsync(1_999)
      expect(opener.getAttribute('aria-busy')).toBe('true')
      expect(page.queryByRole('dialog', { name: uninstallTitle })).toBeNull()

      await vi.advanceTimersByTimeAsync(1)
      expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
      expect(opener.getAttribute('aria-busy')).toBe('false')
      const cancel = within(page.getByRole('dialog', dialog)).getByRole('button', { name: 'Cancel' })
      expect(document.activeElement).toBe(cancel)
      if (entry === 'row') await user.click(cancel)
      else await user.keyboard('{Escape}')
      expect(document.activeElement).toBe(opener)

      await user.click(opener)
      initialRead.resolve(new Response(JSON.stringify(lateUsage)))
      await flushPromises()
      expect(page.queryByRole('dialog', { name: uninstallTitle })).toBeNull()
      expect(opener.getAttribute('aria-busy')).toBe('true')
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(2_000)
      const confirmation = within(page.getByRole('dialog', dialog))
      expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      await user.click(confirmation.getByRole('button', { name: 'Uninstall' }))
      await flushPromises()
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(fetchMock).toHaveBeenLastCalledWith(`/api/sources/${encodeURIComponent(pathologicalModule.name)}?confirmedCacheBytes=unknown`,
        { credentials: 'same-origin', method: 'DELETE' })
      expect(page.queryByRole('dialog')).toBeNull()
      expect(page.getByRole<HTMLButtonElement>('button', { name: 'Install' }).disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['row', 'details'])('cancels removal from the %s and restores the Remove button focus', async (entry) => {
    const pending = deferred<TtsCacheUsage>()
    vi.mocked(api.ttsCacheUsage).mockReturnValueOnce(pending.promise)
    const uninstall = vi.spyOn(api, 'uninstall').mockRejectedValue(new Error('Unexpected uninstall'))
    const page = within(document.body)
    const user = userEvent.setup()
    if (entry === 'details') await user.click(page.getByRole('button', { name: 'Details' }))
    const source = entry === 'details' ? within(page.getByRole('dialog', { name: pathologicalModule.description })) : page
    const opener = source.getByRole('button', { name: 'Remove' })
    await user.click(opener)
    const other = source.getByRole('button', { name: entry === 'row' ? 'Details' : 'Close details' })
    await user.tab()
    expect(document.activeElement).toBe(other)
    pending.resolve(cacheUsage)
    await flushPromises()
    const confirmation = page.getByRole('dialog', { name: uninstallTitle })
    const cancel = within(confirmation).getByRole('button', { name: 'Cancel' })
    expect(document.activeElement).toBe(cancel)

    if (entry === 'row') await user.click(cancel)
    else await user.keyboard('{Escape}')

    expect(page.queryByRole('dialog', { name: uninstallTitle })).toBeNull()
    expect(source.getByRole('button', { name: 'Remove' })).toBe(opener)
    expect(document.activeElement).toBe(opener)
    expect(uninstall).not.toHaveBeenCalled()
  })

  it.each([true, false])('ignores a late usage result after closing Details (cached audio: %s)', async (hasCachedAudio) => {
    const pending = deferred<TtsCacheUsage>()
    const read = vi.mocked(api.ttsCacheUsage).mockReturnValueOnce(pending.promise)
    const uninstall = vi.spyOn(api, 'uninstall').mockRejectedValue(new Error('Unexpected uninstall'))
    const page = within(document.body)
    const user = userEvent.setup()
    const details = page.getByRole('button', { name: 'Details' })
    await user.click(details)
    await user.click(within(page.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
    expect(read).toHaveBeenCalledTimes(1)

    await user.keyboard('{Escape}')
    expect(read.mock.calls[0][0]?.aborted).toBe(true)
    expect(document.activeElement).toBe(details)
    expect(page.getByRole('button', { name: 'Remove' }).getAttribute('aria-busy')).toBe('false')
    pending.resolve({ ...cacheUsage, translations: hasCachedAudio ? cacheUsage.translations : [] })
    await flushPromises()
    expect(page.queryByRole('dialog')).toBeNull()
    expect(uninstall).not.toHaveBeenCalled()
  })

  it('shows only the reclaimable size when some of the audio is shared', async () => {
    const [translation] = cacheUsage.translations
    const sharedBytes = 1_000_000
    const usage = { ...cacheUsage, translations: [
      { ...translation, reclaimableBytes: translation.bytes - sharedBytes },
      { module: 'WEB', bytes: sharedBytes, reclaimableBytes: 0, voices: [{ voice: 'Fixture voice', bytes: sharedBytes }] }
    ] }
    vi.mocked(api.ttsCacheUsage).mockResolvedValueOnce(usage)
    const uninstall = vi.spyOn(api, 'uninstall')
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Remove' }))
    await flushPromises()
    expect(page.getByRole('dialog', {
      name: uninstallTitle,
      description: `${uninstallDescription} Its cached audio (0.23 MB) will also be removed.`
    })).toBeDefined()
    expect(uninstall).not.toHaveBeenCalled()
  })

  it.each(['failed', 'missing'])('asks before removing when the usage readback is %s', async (readback) => {
    const read = vi.mocked(api.ttsCacheUsage)
    if (readback === 'failed') read.mockRejectedValueOnce(new Error('Offline'))
    else read.mockResolvedValueOnce(null as unknown as TtsCacheUsage)
    const uninstall = vi.spyOn(api, 'uninstall').mockRejectedValueOnce(new ApiError(500, {}))
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Remove' }))
    await flushPromises()
    const confirmation = page.getByRole('dialog', {
      name: uninstallTitle,
      description: `${uninstallDescription} Its cached audio will also be removed.`
    })
    expect(uninstall).not.toHaveBeenCalled()

    await userEvent.click(within(confirmation).getByRole('button', { name: 'Uninstall' }))
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 'unknown')
    expect(page.getByRole('alert').textContent?.trim()).toBe('Could not remove this translation. Please try again.')
  })

  it.each(['no linked audio', 'only shared audio'])('uses the existing removal path with %s', async (cacheState) => {
    const shared = { ...cacheUsage.translations[0], reclaimableBytes: 0 }
    const other = { ...shared, module: 'WEB' }
    vi.mocked(api.ttsCacheUsage).mockResolvedValueOnce({
      ...cacheUsage, translations: cacheState === 'only shared audio' ? [shared, other] : [other]
    })
    const uninstall = vi.spyOn(api, 'uninstall').mockRejectedValueOnce(new ApiError(404, {}))
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Remove' }))
    await flushPromises()
    expect(page.queryByRole('dialog')).toBeNull()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 0)
  })

  it('asks for confirmation when audio was added after the zero-byte usage read', async () => {
    const uninstall = vi.spyOn(api, 'uninstall')
      .mockRejectedValueOnce(new ApiError(409, {
        code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: 1_234_567
      }))
      .mockRejectedValueOnce(new ApiError(404, {}))
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Remove' }))
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 0)
    const confirmation = page.getByRole('dialog', {
      name: uninstallTitle,
      description: `${uninstallDescription} Its cached audio (1.23 MB) will also be removed.`
    })
    await userEvent.click(within(confirmation).getByRole('button', { name: 'Uninstall' }))
    await flushPromises()
    expect(uninstall).toHaveBeenNthCalledWith(2, pathologicalModule.name, 1_234_567)
  })

  it.each([
    { bytes: 500_000, impact: 'Its cached audio (0.5 MB) will also be removed.' },
    { bytes: 0, impact: '' },
    { bytes: null, impact: 'Its cached audio will also be removed.' }
  ])('asks again with the updated uninstall impact when reclaimable bytes are $bytes', async ({ bytes, impact }) => {
    vi.mocked(api.ttsCacheUsage).mockResolvedValueOnce(cacheUsage)
    const uninstall = vi.spyOn(api, 'uninstall')
      .mockRejectedValueOnce(new ApiError(409, { code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: bytes }))
      .mockResolvedValueOnce(undefined)
    vi.spyOn(api, 'catalog').mockResolvedValueOnce({
      modules: [pathologicalModule], diagnostics: { refreshedAt: 0, usedCachedCatalog: false, repositories: [] }
    })
    vi.spyOn(api, 'corpusPreferences').mockResolvedValueOnce({})
    const page = within(document.body)
    const user = userEvent.setup()
    await user.click(page.getByRole('button', { name: 'Remove' }))
    const first = page.getByRole('dialog', {
      name: uninstallTitle, description: `${uninstallDescription} Its cached audio (1.23 MB) will also be removed.`
    })
    await user.click(within(first).getByRole('button', { name: 'Uninstall' }))
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 1_234_567)
    expect(useLibrary().isInstalled(pathologicalModule.name)).toBe(true)

    const updated = page.getByRole('dialog', { name: uninstallTitle, description: impact ? `${uninstallDescription} ${impact}` : uninstallDescription })
    const confirm = within(updated)
    expect(document.activeElement).toBe(confirm.getByRole('button', { name: 'Cancel' }))
    await user.click(confirm.getByRole('button', { name: 'Uninstall' }))
    await flushPromises()
    expect(uninstall).toHaveBeenNthCalledWith(2, pathologicalModule.name, bytes ?? 'unknown')
    expect(page.queryByRole('dialog')).toBeNull()
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Install' }).disabled).toBe(false)
  })

  it('drops an outstanding read when administrator access changes', async () => {
    const pending = deferred<TtsCacheUsage>()
    const read = vi.mocked(api.ttsCacheUsage).mockReturnValueOnce(pending.promise)
    const uninstall = vi.spyOn(api, 'uninstall')
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Remove' }))
    expect(read).toHaveBeenCalledTimes(1)

    setLibraryRole('member')
    expect(read.mock.calls[0][0]?.aborted).toBe(true)
    pending.resolve(cacheUsage)
    await flushPromises()
    expect(page.queryByRole('dialog')).toBeNull()
    expect(uninstall).not.toHaveBeenCalled()
  })
})

describe('library removal with a speech cache cleanup failure', () => {
  it.each([true, false])('reconciles from the DELETE response when catalog refresh success is %s', async (refreshSucceeds) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'Module is not installed. Speech cache cleanup failed.'
    }), { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    const pending = deferred<Awaited<ReturnType<typeof api.catalog>>>()
    const catalog = vi.spyOn(api, 'catalog').mockReturnValue(pending.promise)
    vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Details' }))
    const dialog = within(page.getByRole('dialog', { name: pathologicalModule.description }))
    const remove = dialog.getByRole('button', { name: 'Remove' })
    await userEvent.click(remove)
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`/api/sources/${encodeURIComponent(pathologicalModule.name)}?confirmedCacheBytes=0`,
      { credentials: 'same-origin', method: 'DELETE' })
    expect(catalog).toHaveBeenCalledExactlyOnceWith(false)
    expect(remove.getAttribute('aria-busy')).toBe('true')
    if (refreshSucceeds) {
      pending.resolve({
        modules: [pathologicalModule], diagnostics: { refreshedAt: 0, usedCachedCatalog: false, repositories: [] }
      })
    } else {
      pending.reject(new Error('Catalog unavailable'))
    }
    await flushPromises()

    expect(page.queryByRole('dialog')).toBeNull()
    expect(page.getByRole('alert').textContent?.trim()).toContain(`${pathologicalModule.name} is no longer installed. Speech cache cleanup failed.`)
    expect(page.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(useLibrary().installedCount).toBe(0)
    expect(useLibrary().removing.size).toBe(0)
    if (refreshSucceeds) expect(page.getByRole('button', { name: 'Install' })).toBeDefined()
    else expect(page.getByRole('alert').textContent).toContain('Refresh sources to update the catalog.')
  })
})

describe('library dialog accessibility', () => {
  it.each(['Escape', 'button', 'backdrop'])('opens details with the keyboard, traps focus, and returns it after %s dismissal', async (dismissal) => {
    const user = userEvent.setup()
    const details = wrapper.get('button.details').element as HTMLElement
    details.focus()
    await user.keyboard('{Enter}')
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(pathologicalModule.description)
    const close = dialog.querySelector<HTMLButtonElement>('[aria-label="Close details"]')!
    expect(document.activeElement).toBe(close)
    await user.tab({ shift: true })
    expect(document.activeElement?.textContent?.trim()).toBe('Remove')
    await user.tab()
    expect(document.activeElement).toBe(close)
    // Public-domain consent is disabled and must be skipped by Tab.
    await user.tab()
    expect(document.activeElement?.textContent?.trim()).toBe('Remove')
    if (dismissal === 'Escape') await user.keyboard('{Escape}')
    else if (dismissal === 'button') await user.click(close)
    else await user.click(dialog)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(details)
  })

  it('announces a failed source refresh while preserving cached sources', async () => {
    vi.spyOn(api, 'catalog').mockRejectedValueOnce(new Error('Repository offline'))
    vi.spyOn(api, 'corpusPreferences').mockResolvedValueOnce({})
    await useLibrary().load(true)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Repository offline')
    expect(wrapper.find('button.details').exists()).toBe(true)
  })
})

describe('library installation from details', () => {
  const available = { ...pathologicalModule, installed: false, aiEligibility: 'public-domain' as const }

  const catalog = (modules: typeof available[]) => ({
    modules, diagnostics: { refreshedAt: 0, usedCachedCatalog: false, repositories: [] }
  })

  async function open(module = available) {
    const card = wrapper.findAll('article').find(row => row.text().includes(module.description))!
    await userEvent.click(within(card.element).getByRole('button', { name: 'Details' }))
    return document.body.querySelector<HTMLElement>('[role="dialog"]')!
  }

  it.each(['success', 'failure'] as const)('keeps both installed rows after concurrent installs and an obsolete reload %s', async (outcome) => {
    const library = useLibrary()
    const other = { ...available, id: 'Other:source', name: 'OtherSource', description: 'Other source' }
    library.modules = [available, other]
    await nextTick()
    const installA = deferred<void>(), installB = deferred<void>()
    const reloadA = deferred<ReturnType<typeof catalog>>(), reloadB = deferred<ReturnType<typeof catalog>>()
    const install = vi.spyOn(api, 'install').mockReturnValueOnce(installA.promise).mockReturnValueOnce(installB.promise)
    const load = vi.spyOn(api, 'catalog').mockReturnValueOnce(reloadA.promise).mockReturnValueOnce(reloadB.promise)
    vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
    const row = (description: string) => within(wrapper.findAll('article').find(row => row.text().includes(description))!.element)
    await userEvent.click(row(available.description).getByRole('button', { name: 'Install' }))
    await userEvent.click(row(other.description).getByRole('button', { name: 'Install' }))
    expect(install).toHaveBeenCalledTimes(2)
    installA.resolve()
    await flushPromises()
    expect(load).toHaveBeenCalledTimes(1)
    installB.resolve()
    await flushPromises()
    expect(load).toHaveBeenCalledTimes(2)
    reloadB.resolve(catalog([{ ...available, installed: true }, { ...other, installed: true }]))
    await flushPromises()
    expect(wrapper.text()).toContain('2 installed')
    if (outcome === 'success') reloadA.resolve(catalog([{ ...available, installed: true }, other]))
    else reloadA.reject(new Error('Obsolete catalog error'))
    await flushPromises()
    expect(wrapper.text()).toContain('2 installed')
    expect(row(available.description).getByRole('button', { name: 'Remove' })).toBeDefined()
    expect(row(other.description).getByRole('button', { name: 'Remove' })).toBeDefined()
    expect(row(other.description).queryByRole('button', { name: 'Install' })).toBeNull()
    expect(library.installIssues).toEqual({})
    expect(library.error).toBeNull()
  })

  it('shows drawer-first install progress, exposes failure and retry, and updates live installed actions after refresh', async () => {
    const library = useLibrary()
    library.modules = [available]
    await nextTick()
    const held = deferred<void>()
    const retry = deferred<void>()
    const refreshed = deferred<ReturnType<typeof catalog>>()
    let reportProgress!: (pct: number) => void
    const install = vi.spyOn(api, 'install').mockImplementationOnce((_repo, _name, progress) => {
      reportProgress = progress
      return held.promise
    }).mockImplementationOnce((_repo, _name, progress) => {
      reportProgress = progress
      return retry.promise
    })
    const reload = vi.spyOn(api, 'catalog').mockReturnValue(refreshed.promise)
    vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
    const dialog = await open()
    const details = within(dialog)
    const button = () => details.getByRole<HTMLButtonElement>('button', { name: /Install from/ })
    const start = button()
    start.click()
    start.click()
    await nextTick()
    expect(install).toHaveBeenCalledTimes(1)
    expect(start.getAttribute('aria-busy')).toBe('true')
    expect(start.disabled || start.getAttribute('aria-disabled') === 'true').toBe(true)
    reportProgress(42)
    await nextTick()
    expect(details.getByRole('status').textContent).toContain('42%')
    expect(wrapper.get('article').text()).toContain('Installing 42%')

    held.reject(new Error('Repository unavailable'))
    await flushPromises()
    expect(details.getByRole('alert').textContent).toContain('Repository unavailable')
    expect(button().disabled).toBe(false)
    expect(reload).not.toHaveBeenCalled()

    button().click()
    await nextTick()
    expect(install.mock.calls.map(([repo, name]) => [repo, name])).toEqual([
      [available.repository, available.name], [available.repository, available.name]
    ])
    expect(details.queryByRole('alert')).toBeNull()
    reportProgress(100)
    retry.resolve(undefined)
    await flushPromises()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(button().getAttribute('aria-busy')).toBe('true')
    refreshed.resolve(catalog([{ ...available, installed: true }]))
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).toBe(dialog)
    expect(details.queryByRole('button', { name: /Install from/ })).toBeNull()
    expect(details.getByRole('button', { name: 'Remove' })).toBeDefined()
    expect(details.getByRole('checkbox', { name: /Allow AI/ })).toBeDefined()
    await library.install(available) // a stale event cannot reinstall a now-installed source
    expect(install).toHaveBeenCalledTimes(2)
    setLibraryRole('member')
    await nextTick()
    expect(details.queryByRole('button', { name: 'Remove' })).toBeNull()
  })

  it('shows the row-first pending state and only that source’s error when details opens', async () => {
    const library = useLibrary()
    const other = { ...available, id: 'Other:source', repository: 'Other', description: 'Other repository source' }
    library.modules = [available, other]
    await nextTick()
    const held = deferred<void>()
    const install = vi.spyOn(api, 'install').mockReturnValue(held.promise)
    const source = wrapper.findAll('article').find(row => row.text().includes(available.description))!
    const button = within(source.element).getByRole('button', { name: 'Install' })
    button.click()
    await nextTick()
    const firstDialog = await open()
    const first = within(firstDialog)
    expect(first.getByRole('status').textContent).toContain('Installing')
    expect(first.getByRole('button', { name: /Install from/ }).getAttribute('aria-busy')).toBe('true')
    held.reject(new Error('First source offline'))
    await flushPromises()
    expect(first.getByRole('alert').textContent).toContain('First source offline')
    await userEvent.click(first.getByRole('button', { name: 'Close details' }))
    const secondDialog = await open(other)
    expect(within(secondDialog).queryByRole('alert')).toBeNull()
    expect(within(secondDialog).getByRole('button', { name: 'Install from Other' })).toBeDefined()
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('retries only the catalog refresh after a confirmed install whose refresh fails', async () => {
    const library = useLibrary()
    library.modules = [available]
    await nextTick()
    const install = vi.spyOn(api, 'install').mockResolvedValue(undefined)
    const reload = vi.spyOn(api, 'catalog')
      .mockRejectedValueOnce(new Error('Catalog offline'))
      .mockResolvedValueOnce(catalog([{ ...available, installed: true }]))
    vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
    const dialog = await open()
    const details = within(dialog)
    await userEvent.click(details.getByRole('button', { name: /Install from/ }))
    await flushPromises()
    expect(details.getByRole('alert').textContent).toContain('Catalog offline')
    expect(details.queryByRole('button', { name: /Install from/ })).toBeNull()
    expect(wrapper.get('article').text()).toContain('Refresh catalog')
    await library.install(available)
    expect(install).toHaveBeenCalledTimes(1)
    await userEvent.click(details.getByRole('button', { name: 'Refresh catalog' }))
    await flushPromises()
    expect(install).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(2)
    expect(details.queryByRole('alert')).toBeNull()
    expect(details.getByRole('button', { name: 'Remove' })).toBeDefined()
  })

  it('tracks the selected repository identity across a catalog replacement with overlapping module names', async () => {
    const library = useLibrary()
    const other = { ...available, id: 'Other:source', repository: 'Other', description: 'Other repository source' }
    library.modules = [available, other]
    await nextTick()
    const dialog = await open(other)
    const details = within(dialog)
    expect(details.getByRole('button', { name: 'Install from Other' })).toBeDefined()
    library.modules = [{ ...available, installed: true }, { ...other, description: 'Updated other source' }]
    await nextTick()
    expect(details.getByRole('heading').textContent).toContain('Updated other source')
    expect(details.getByRole('button', { name: 'Install from Other' })).toBeDefined()
    expect(details.queryByRole('button', { name: 'Remove' })).toBeNull()
    library.modules = [{ ...available, installed: true }, { ...other, installed: true, description: 'Updated other source' }]
    await nextTick()
    expect(details.queryByRole('button', { name: 'Install from Other' })).toBeNull()
    expect(details.getByRole('button', { name: 'Remove' })).toBeDefined()
    library.modules = [{ ...available, installed: true }]
    await nextTick()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    library.modules = [{ ...available, installed: true }, other]
    await nextTick()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe('library removal while a request is pending', () => {
  function rowRemove() {
    return within(wrapper.get('article').element).getByRole<HTMLButtonElement>('button', { name: 'Remove' })
  }

  async function openDrawer() {
    await userEvent.click(within(wrapper.get('article').element).getByRole('button', { name: 'Details' }))
    return within(document.body).getByRole('dialog', { name: pathologicalModule.description })
  }

  function drawerRemove(dialog: HTMLElement) {
    return within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Remove' })
  }

  function expectPending(button: HTMLButtonElement, pending: boolean) {
    for (const attribute of ['aria-disabled', 'aria-busy']) {
      if (pending) expect(button.getAttribute(attribute), attribute).toBe('true')
      else expect(button.getAttribute(attribute), attribute).not.toBe('true')
    }
  }

  function mockRefresh() {
    const catalog = vi.spyOn(api, 'catalog').mockResolvedValue({
      modules: [pathologicalModule],
      diagnostics: { refreshedAt: 0, usedCachedCatalog: false, repositories: [] }
    })
    vi.spyOn(api, 'corpusPreferences').mockResolvedValue({})
    return catalog
  }

  it('shares row-first pending state with the drawer and refreshes only once after success', async () => {
    const held = deferred<void>()
    const uninstall = vi.spyOn(api, 'uninstall').mockReturnValue(held.promise)
    const catalog = mockRefresh()
    const row = rowRemove()
    expectPending(row, false)

    // Same render tick: neither click can rely on the pending prop having rendered.
    row.click()
    row.click()
    expect(api.ttsCacheUsage).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 0)
    await nextTick()
    expectPending(row, true)

    const dialog = await openDrawer()
    const drawer = drawerRemove(dialog)
    expectPending(drawer, true)
    drawer.click()
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 0)
    expect(catalog).not.toHaveBeenCalled()
    expect(within(document.body).getByRole('dialog')).toBe(dialog)
    expectPending(row, true)
    expectPending(drawer, true)

    held.resolve(undefined)
    await flushPromises()
    expect(within(document.body).queryByRole('dialog')).toBeNull()
    expect(within(wrapper.get('article').element).getByRole<HTMLButtonElement>('button', { name: 'Install' }).disabled).toBe(false)
    expect(useLibrary().removing.has(pathologicalModule.name)).toBe(false)
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 0)
    expect(catalog).toHaveBeenCalledTimes(1)
  })

  it('shares drawer-first pending state with the row and allows a new attempt after a 403', async () => {
    const held = deferred<void>()
    const retry = deferred<void>()
    const uninstall = vi.spyOn(api, 'uninstall')
      .mockReturnValueOnce(held.promise)
      .mockReturnValue(retry.promise)
    const catalog = mockRefresh()
    const row = rowRemove()
    const dialog = await openDrawer()
    const drawer = drawerRemove(dialog)
    expectPending(row, false)
    expectPending(drawer, false)

    drawer.click()
    drawer.click()
    expect(api.ttsCacheUsage).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 0)
    await nextTick()
    expectPending(drawer, true)
    expectPending(row, true)
    // Deliberate dispatch to the otherwise inert background row exercises the shared guard.
    row.click()
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name, 0)
    expect(catalog).not.toHaveBeenCalled()
    expect(within(document.body).getByRole('dialog')).toBe(dialog)

    held.reject(new ApiError(403, { error: 'Administrator access required' }))
    await flushPromises()
    expect(within(document.body).getByRole('dialog')).toBe(dialog)
    expect(within(dialog).getByRole('alert').textContent?.trim()).toBe('Only an administrator can remove translations.')
    expectPending(row, false)
    expectPending(drawer, false)
    expect(catalog).not.toHaveBeenCalled()

    drawer.click()
    await flushPromises()
    expect(uninstall.mock.calls).toEqual([[pathologicalModule.name, 0], [pathologicalModule.name, 0]])
    expectPending(row, true)
    expectPending(drawer, true)
    retry.resolve(undefined)
    await flushPromises()
    expect(within(document.body).queryByRole('dialog')).toBeNull()
    expect(useLibrary().removing.has(pathologicalModule.name)).toBe(false)
    expect(catalog).toHaveBeenCalledTimes(1)
    expect(uninstall).toHaveBeenCalledTimes(2)
  })

  it('preserves the displayed drawer error when a remove click is dropped during another caller’s pending request', async () => {
    const held = deferred<void>()
    const uninstall = vi.spyOn(api, 'uninstall')
      .mockRejectedValueOnce(new ApiError(403, { error: 'Administrator access required' }))
      .mockReturnValue(held.promise)
    const catalog = mockRefresh()
    const dialog = await openDrawer()
    const drawer = drawerRemove(dialog)
    drawer.click()
    await flushPromises()
    const message = 'Only an administrator can remove translations.'
    expect(within(dialog).getByRole('alert').textContent?.trim()).toBe(message)

    // A different caller can start removal without dismissing this screen's alert.
    const attempt = useLibrary().uninstall(pathologicalModule.name)
    const failure = new Error('Offline')
    await nextTick()
    expectPending(drawer, true)
    expect(within(dialog).getByRole('alert').textContent?.trim()).toBe(message)
    drawer.click()
    await flushPromises()
    expect(within(document.body).getByRole('dialog')).toBe(dialog)
    expect(within(dialog).queryByRole('alert')?.textContent?.trim()).toBe(message)
    expect(uninstall.mock.calls).toEqual([[pathologicalModule.name, 0], [pathologicalModule.name]])
    expect(catalog).not.toHaveBeenCalled()

    const rejected = expect(attempt).rejects.toBe(failure)
    held.reject(failure)
    await rejected
    await nextTick()
    expectPending(drawer, false)
    expect(within(dialog).getByRole('alert').textContent?.trim()).toBe(message)
    expect(catalog).not.toHaveBeenCalled()
  })
})

describe('shared semantic indexing control', () => {
  const restrictedModule = {
    ...pathologicalModule, installed: true,
    aiEligibility: 'review-required' as const, corpusSourceIdentity: 'installed-repository:reviewed-source'
  }

  it('limits the indexing control to administrators', async () => {
    setLibraryRole('member')
    await nextTick()
    await userEvent.click(within(wrapper.get('article').element).getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: pathologicalModule.description }))
    expect(dialog.queryByRole('checkbox')).toBeNull()
    expect(dialog.getByText('License')).toBeDefined()

    setLibraryRole('admin')
    await nextTick()
    const toggle = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Allow AI and semantic indexing for everyone' })
    expect(toggle.checked).toBe(true)
    expect(toggle.disabled).toBe(true)
  })

  it.each([false, true])('reconciles checked state (%s) before prompting for shared use', async (initiallyChecked) => {
    const module = { ...restrictedModule, repository: 'Installed archive', version: '1.2', distributionLicense: 'Fixture license' }
    const library = useLibrary()
    library.modules = [module]
    library.preferences = { [module.name]: false }
    const save = vi.spyOn(api, 'setCorpusPreference').mockResolvedValue(undefined)
    await nextTick()
    await userEvent.click(within(wrapper.get('article').element).getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: module.description }))
    const toggle = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Allow AI and semantic indexing for everyone' })
    expect(toggle.checked).toBe(false)
    toggle.checked = initiallyChecked
    const promptStates: boolean[] = []
    const confirm = vi.fn(() => {
      promptStates.push(toggle.matches(':checked'))
      return promptStates.length === 2
    })
    vi.stubGlobal('confirm', confirm)
    const inputStates: boolean[] = []
    toggle.addEventListener('input', () => inputStates.push(toggle.checked))
    await userEvent.click(toggle)
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('shared embedding provider'))
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('Installed archive'))
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('1.2'))
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('Fixture license'))
    expect(promptStates).toEqual([false])
    expect(save).not.toHaveBeenCalled()
    expect(toggle.checked).toBe(false)
    expect(library.preferences[module.name]).toBe(false)
    expect(document.activeElement).toBe(toggle)
    expect(inputStates).toEqual(initiallyChecked ? [false] : [])
    expect(dialog.queryByRole('alert')).toBeNull()

    await userEvent.click(toggle)
    await flushPromises()
    expect(promptStates).toEqual([false, false])
    expect(save).toHaveBeenCalledExactlyOnceWith(module.name, true, module.corpusSourceIdentity)
    expect(toggle.checked).toBe(true)
    expect(library.preferences[module.name]).toBe(true)
  })

  it.each([false, true])('restores the committed indexing preference when a save is rejected (%s)', async (committed) => {
    const module = restrictedModule
    const library = useLibrary()
    library.modules = [module]
    library.preferences = { [module.name]: committed }
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const save = vi.spyOn(api, 'setCorpusPreference')
      .mockRejectedValueOnce(new ApiError(400, { error: 'Refresh Library and review the installed source again.' }))
      .mockResolvedValueOnce(undefined)
    await nextTick()
    await userEvent.click(within(wrapper.get('article').element).getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: module.description }))
    const toggle = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Allow AI and semantic indexing for everyone' })
    expect(toggle.checked).toBe(committed)

    await userEvent.click(toggle)
    await flushPromises()
    const expected = committed ? [module.name, false] : [module.name, true, module.corpusSourceIdentity]
    expect(save.mock.calls).toEqual([expected])
    expect(library.preferences[module.name]).toBe(committed)
    expect(toggle.checked).toBe(committed)
    expect(dialog.getByRole('alert').textContent?.trim())
      .toBe('Could not save shared indexing preference. Refresh Library and review the installed source again.')
    expect(document.activeElement).toBe(toggle)

    await userEvent.click(toggle)
    await flushPromises()
    expect(save.mock.calls).toEqual([expected, expected])
    expect(library.preferences[module.name]).toBe(!committed)
    expect(toggle.checked).toBe(!committed)
    expect(dialog.queryByRole('alert')).toBeNull()
  })

  it.each([false, true])('blocks unbound consent while allowing revocation (%s)', async (committed) => {
    const module = { ...restrictedModule, corpusSourceIdentity: undefined }
    const library = useLibrary()
    library.modules = [module]
    library.preferences = { [module.name]: committed }
    const confirm = vi.fn().mockReturnValue(true)
    vi.stubGlobal('confirm', confirm)
    const save = vi.spyOn(api, 'setCorpusPreference').mockResolvedValue(undefined)
    await nextTick()
    await userEvent.click(within(wrapper.get('article').element).getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: module.description }))
    const toggle = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Allow AI and semantic indexing for everyone' })
    expect(toggle.checked).toBe(committed)
    expect(toggle.disabled).toBe(!committed)
    expect(dialog.getByText('Refresh Library to review this source before enabling shared indexing.')).toBeDefined()

    await userEvent.click(toggle)
    await flushPromises()
    expect(confirm).not.toHaveBeenCalled()
    expect(save.mock.calls).toEqual(committed ? [[module.name, false]] : [])
    expect(toggle.checked).toBe(false)
    expect(toggle.disabled).toBe(true)
  })

  it('keeps the committed value and prevents another save while an indexing update is pending', async () => {
    const module = restrictedModule
    useLibrary().modules = [module]
    const confirm = vi.fn().mockReturnValue(true)
    vi.stubGlobal('confirm', confirm)
    const held = deferred<void>()
    const save = vi.spyOn(api, 'setCorpusPreference').mockReturnValue(held.promise)
    await nextTick()
    await userEvent.click(within(wrapper.get('article').element).getByRole('button', { name: 'Details' }))
    const dialog = within(within(document.body).getByRole('dialog', { name: module.description }))
    const toggle = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Allow AI and semantic indexing for everyone' })

    await userEvent.click(toggle)
    expect(toggle.checked).toBe(false)
    expect(toggle.getAttribute('aria-busy')).toBe('true')
    expect(toggle.getAttribute('aria-disabled')).toBe('true')
    await userEvent.click(toggle)
    expect(toggle.checked).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledExactlyOnceWith(module.name, true, module.corpusSourceIdentity)

    held.resolve()
    await flushPromises()
    expect(toggle.checked).toBe(true)
    expect(toggle.getAttribute('aria-busy')).toBe('false')
    expect(toggle.hasAttribute('aria-disabled')).toBe(false)
    expect(document.activeElement).toBe(toggle)
  })
})
