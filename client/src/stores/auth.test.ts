import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { api, invalidateAccountRequests } from '../services/api'
import { useAuth } from './auth'

function response(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

describe('auth store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
  })

  it('discovers first-run bootstrap state', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ state: 'bootstrap' }))
    const auth = useAuth()

    await auth.initialize()

    expect(auth.state).toBe('bootstrap')
    expect(auth.user).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/status',
      expect.objectContaining({ credentials: 'same-origin' })
    )
  })

  it('stores the authenticated owner after bootstrap', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({
      user: { id: 'owner-id', username: 'Owner', role: 'admin', mustChangePassword: false, setupCompleted: true }
    }, 201))
    const auth = useAuth()

    await auth.bootstrap('Owner', 'correct horse battery staple')

    expect(auth.authenticated).toBe(true)
    expect(auth.isAdmin).toBe(true)
    expect(auth.user?.username).toBe('Owner')
  })

  it('keeps the server onboarding flags through login, session restore, password change, and setup', async () => {
    const forced = {
      id: 'member-id', username: 'Reader', role: 'member',
      mustChangePassword: true, setupCompleted: false
    }
    const readyForSetup = { ...forced, mustChangePassword: false }
    const completed = { ...readyForSetup, setupCompleted: true }
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response({ user: forced }))
      .mockResolvedValueOnce(response({ state: 'authenticated', user: forced }))
      .mockResolvedValueOnce(response(undefined, 204))
      .mockResolvedValueOnce(response(undefined, 204))
      .mockResolvedValueOnce(response(undefined, 204))
      .mockResolvedValueOnce(response({ user: completed }))
      .mockResolvedValueOnce(response({ state: 'authenticated', user: completed }))
    const auth = useAuth()

    await auth.login('Reader', 'temporary reader password')
    expect(auth.authenticated).toBe(true)
    expect(auth.user).toEqual(forced)

    // A fresh store must learn the required state from the session response.
    setActivePinia(createPinia())
    const restored = useAuth()
    await restored.initialize()
    expect(restored.authenticated).toBe(true)
    expect(restored.user).toEqual(forced)
    await restored.changePassword('temporary reader password', 'permanent reader password')
    expect(restored.user).toEqual(readyForSetup)
    await restored.completeSetup()
    expect(restored.user).toEqual(completed)
    await restored.logout()
    expect(restored.user).toBeNull()
    await restored.login('Reader', 'permanent reader password')
    expect(restored.user).toEqual(completed)
    await restored.initialize()
    expect(restored.user).toEqual(completed)

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/login', '/api/auth/status', '/api/auth/password', '/api/auth/setup-complete',
      '/api/auth/logout', '/api/auth/login', '/api/auth/status'
    ])
  })

  it('returns to login when an authenticated API request expires', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response({
        state: 'authenticated',
        user: { id: 'member-id', username: 'Reader', role: 'member', mustChangePassword: false, setupCompleted: true }
      }))
      .mockResolvedValueOnce(response({ error: 'Authentication required' }, 401))
    const auth = useAuth()
    await auth.initialize()
    expect(auth.authenticated).toBe(true)

    await expect(api.users()).rejects.toMatchObject({ status: 401 })

    expect(auth.state).toBe('anonymous')
    expect(auth.user).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('clears local identity even if logout cannot reach the server', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    const auth = useAuth()
    auth.state = 'authenticated'
    auth.user = { id: 'owner-id', username: 'Owner', role: 'admin', mustChangePassword: false, setupCompleted: true }

    await expect(auth.logout()).resolves.toBeUndefined()

    expect(auth.state).toBe('anonymous')
    expect(auth.user).toBeNull()
  })

  it('ignores an obsolete unauthorized response after identity changes', async () => {
    let finish!: (value: Response) => void
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response({
        state: 'authenticated', user: { id: 'first', username: 'Reader', role: 'member', mustChangePassword: false, setupCompleted: true }
      }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
    const auth = useAuth()
    await auth.initialize()
    const pending = api.users()
    invalidateAccountRequests()
    auth.user = { id: 'current', username: 'Current', role: 'member', mustChangePassword: false, setupCompleted: true }
    finish(response({ error: 'Authentication required' }, 401))
    await expect(pending).rejects.toMatchObject({ status: 401 })
    expect(auth.user?.id).toBe('current')
    expect(auth.authenticated).toBe(true)
  })

  describe('password change required responses', () => {
    const member = {
      id: 'member-id', username: 'Reader', role: 'member',
      mustChangePassword: false, setupCompleted: true
    }
    const flaggedMember = { ...member, mustChangePassword: true }
    const gate = { error: 'Password change required' }
    const gateError = { status: 403, message: gate.error, body: gate }

    it('refreshes status once and marks the authenticated member as requiring a password change', async () => {
      const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(response({ state: 'authenticated', user: member }))
        .mockResolvedValueOnce(response(gate, 403))
        .mockResolvedValueOnce(response({ state: 'authenticated', user: flaggedMember }))
      const auth = useAuth()
      await auth.initialize()

      await expect(api.notes()).rejects.toMatchObject(gateError)

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        '/api/auth/status', '/api/notes', '/api/auth/status'
      ])
      expect(fetchMock).toHaveBeenLastCalledWith('/api/auth/status', {
        credentials: 'same-origin', cache: 'no-store'
      })
      expect(auth.authenticated).toBe(true)
      expect(auth.user).toEqual(flaggedMember)
    })

    it('keeps an unrelated 403 without refreshing status', async () => {
      const forbidden = { error: 'Administrator access required' }
      const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(response({ state: 'authenticated', user: member }))
        .mockResolvedValueOnce(response(forbidden, 403))
        .mockResolvedValueOnce(response({ state: 'authenticated', user: flaggedMember }))
      const auth = useAuth()
      await auth.initialize()

      await expect(api.users()).rejects.toMatchObject({ status: 403, message: forbidden.error, body: forbidden })

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/status', '/api/users'])
      expect(auth.authenticated).toBe(true)
      expect(auth.user).toEqual(member)
    })

    it('keeps the last session and original 403 when the status refresh fails', async () => {
      const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(response({ state: 'authenticated', user: member }))
        .mockResolvedValueOnce(response(gate, 403))
        .mockRejectedValueOnce(new TypeError('Network unavailable'))
      const auth = useAuth()
      await auth.initialize()

      await expect(api.notes()).rejects.toMatchObject(gateError)

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        '/api/auth/status', '/api/notes', '/api/auth/status'
      ])
      expect(auth.authenticated).toBe(true)
      expect(auth.user).toEqual(member)
    })

    it('keeps the password flag cleared when a gate response arrives after a password change', async () => {
      let finish!: (value: Response) => void
      const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(response({ state: 'authenticated', user: flaggedMember }))
        .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
        .mockResolvedValueOnce(response(undefined, 204))
        .mockResolvedValueOnce(response({ state: 'authenticated', user: member }))
      const auth = useAuth()
      await auth.initialize()
      const pending = api.notes()
      await auth.changePassword('temporary reader password', 'permanent reader password')
      expect(auth.user).toEqual(member)

      finish(response(gate, 403))
      await expect(pending).rejects.toMatchObject(gateError)

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        '/api/auth/status', '/api/notes', '/api/auth/password', '/api/auth/status'
      ])
      expect(auth.authenticated).toBe(true)
      expect(auth.user).toEqual(member)
    })

    it('stays anonymous when a gate response arrives after logout', async () => {
      let finish!: (value: Response) => void
      const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(response({ state: 'authenticated', user: member }))
        .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
        .mockResolvedValueOnce(response(undefined, 204))
        .mockResolvedValueOnce(response({ state: 'anonymous' }))
      const auth = useAuth()
      await auth.initialize()
      const pending = api.notes()
      await auth.logout()

      finish(response(gate, 403))
      await expect(pending).rejects.toMatchObject(gateError)

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        '/api/auth/status', '/api/notes', '/api/auth/logout', '/api/auth/status'
      ])
      expect(auth.state).toBe('anonymous')
      expect(auth.user).toBeNull()
    })

    it('stays anonymous when a status refresh started before logout returns a flagged member', async () => {
      let finish!: (value: Response) => void
      const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(response({ state: 'authenticated', user: member }))
        .mockResolvedValueOnce(response(gate, 403))
        .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
        .mockResolvedValueOnce(response(undefined, 204))
      const auth = useAuth()
      await auth.initialize()
      const pending = expect(api.notes()).rejects.toMatchObject(gateError)
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
      await auth.logout()

      finish(response({ state: 'authenticated', user: flaggedMember }))
      await pending

      expect(auth.state).toBe('anonymous')
      expect(auth.user).toBeNull()
    })
  })
})
