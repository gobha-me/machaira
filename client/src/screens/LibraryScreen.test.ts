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
import { ApiError, api, type UserRole } from '../services/api'
import { pathologicalModule } from '../test/fixtures/moduleInfo'
import { deferred } from '../test/fixtures/deferred'

function setLibraryRole(role: UserRole | 'signed-out'): void {
  const auth = useAuth()
  auth.state = role === 'signed-out' ? 'anonymous' : 'authenticated'
  auth.user = role === 'signed-out' ? null : {
    id: 'library-user', username: 'Library user', role, mustChangePassword: false, setupCompleted: true
  }
}

let wrapper: VueWrapper
beforeEach(() => {
  vi.restoreAllMocks()
  const pinia = createPinia()
  setActivePinia(pinia)
  setLibraryRole('admin')
  const library = useLibrary()
  library.loaded = true
  library.modules = [{ ...pathologicalModule, installed: true, aiEligibility: 'public-domain' }]
  wrapper = mount(LibraryScreen, { attachTo: document.body, global: { plugins: [pinia] } })
})
afterEach(() => {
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
    const uninstall = vi.spyOn(api, 'uninstall')
      .mockRejectedValueOnce(new ApiError(403, { error: 'Administrator access required' }))
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Details' }))
    const dialog = page.getByRole('dialog', { name: pathologicalModule.description })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await flushPromises()

    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name)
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
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name)
    expect(within(dialog).getByRole('alert').textContent?.trim()).toBe(message)
    expect(page.getByRole('dialog')).toBe(dialog)

    await userEvent.click(within(dialog).getByRole('button', { name: 'Close details' }))
    await userEvent.click(page.getByRole('button', { name: 'Remove' }))
    await flushPromises()
    expect(page.getByRole('alert').textContent?.trim()).toBe(message)
  })

  it('closes the details drawer and offers Install after a successful uninstall', async () => {
    const uninstall = vi.spyOn(api, 'uninstall').mockResolvedValueOnce(undefined)
    vi.spyOn(api, 'catalog').mockResolvedValueOnce({
      modules: [pathologicalModule],
      diagnostics: { refreshedAt: 0, usedCachedCatalog: false, repositories: [] }
    })
    vi.spyOn(api, 'corpusPreferences').mockResolvedValueOnce({})
    const page = within(document.body)
    await userEvent.click(page.getByRole('button', { name: 'Details' }))
    const dialog = page.getByRole('dialog', { name: pathologicalModule.description })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await flushPromises()

    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name)
    expect(page.queryByRole('dialog')).toBeNull()
    expect(page.getByRole<HTMLButtonElement>('button', { name: 'Install' }).disabled).toBe(false)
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
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name)
    await nextTick()
    expectPending(row, true)

    const dialog = await openDrawer()
    const drawer = drawerRemove(dialog)
    expectPending(drawer, true)
    drawer.click()
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name)
    expect(catalog).not.toHaveBeenCalled()
    expect(within(document.body).getByRole('dialog')).toBe(dialog)
    expectPending(row, true)
    expectPending(drawer, true)

    held.resolve(undefined)
    await flushPromises()
    expect(within(document.body).queryByRole('dialog')).toBeNull()
    expect(within(wrapper.get('article').element).getByRole<HTMLButtonElement>('button', { name: 'Install' }).disabled).toBe(false)
    expect(useLibrary().removing.has(pathologicalModule.name)).toBe(false)
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name)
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
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name)
    await nextTick()
    expectPending(drawer, true)
    expectPending(row, true)
    // Deliberate dispatch to the otherwise inert background row exercises the shared guard.
    row.click()
    await flushPromises()
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(pathologicalModule.name)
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
    await nextTick()
    expect(uninstall.mock.calls).toEqual([[pathologicalModule.name], [pathologicalModule.name]])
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
    expect(uninstall.mock.calls).toEqual([[pathologicalModule.name], [pathologicalModule.name]])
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
