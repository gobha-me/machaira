import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { buildApp } from '../src/app.ts'
import { AuthService } from '../src/auth.ts'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { provisionMemberSession } from './fixtures/member-session.ts'

function cookie(response: { headers: Record<string, string | string[] | undefined> }): string {
  const header = response.headers['set-cookie']
  const value = Array.isArray(header) ? header[0] : header
  assert.ok(value)
  return value.split(';', 1)[0]
}

describe('authentication API', () => {
  it('accepts empty JSON logout, preserves sessions on malformed JSON, and keeps credential routes strict', async () => {
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    await app.ready()
    try {
      const session = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      const headers = { cookie: session, 'content-type': 'application/json' }
      for (const payload of ['{', ' ', '{"__proto__":{"admin":true}}', '{"constructor":{"prototype":{"admin":true}}}']) {
        const rejected = await app.inject({
          method: 'POST', url: '/api/auth/logout', headers, payload
        })
        assert.equal(rejected.statusCode, 400)
        assert.equal(rejected.json().code, 'FST_ERR_CTP_INVALID_JSON_BODY')
        assert.equal(rejected.headers['set-cookie'], undefined)
      }
      assert.equal((await app.inject({
        method: 'POST', url: '/api/auth/logout', headers, payload: ' '.repeat(1024 * 1024 + 1)
      })).statusCode, 413)
      assert.equal((await app.inject({
        method: 'GET', url: '/api/auth/status', headers: { cookie: session }
      })).json().state, 'authenticated')

      for (const url of ['/api/auth/login', '/api/auth/password']) {
        const emptyCredentials = await app.inject({ method: 'POST', url, headers, payload: '' })
        assert.equal(emptyCredentials.statusCode, 400)
        assert.equal(emptyCredentials.json().code, 'FST_ERR_CTP_EMPTY_JSON_BODY')
      }
      const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers, payload: '' })
      assert.equal(logout.statusCode, 204)
      assert.equal(logout.body, '')
      assert.match(String(logout.headers['set-cookie']), /Max-Age=0|Expires=Thu, 01 Jan 1970/)
      assert.equal((await app.inject({
        method: 'GET', url: '/api/auth/status', headers: { cookie: session }
      })).json().state, 'anonymous')
      assert.equal((await app.inject({
        method: 'POST', url: '/api/auth/logout', headers, payload: ''
      })).statusCode, 401)
    } finally {
      await app.close()
    }
  })

  it('bootstraps once, gates APIs, and manages accounts and sessions', async () => {
    const app = await buildApp({
      databasePath: ':memory:',
      secretKey: randomBytes(32),
      logger: false,
      registerFeatureRoutes: false
    })
    await app.ready()

    try {
      const initial = await app.inject({ method: 'GET', url: '/api/auth/status' })
      assert.equal(initial.statusCode, 200)
      assert.equal(initial.json().state, 'bootstrap')

      const health = await app.inject({ method: 'GET', url: '/api/health' })
      assert.equal(health.statusCode, 200)
      const gated = await app.inject({ method: 'GET', url: '/api/users' })
      assert.equal(gated.statusCode, 401)
      const gatedConnections = await app.inject({
        method: 'POST', url: '/api/connections', payload: { seeds: [] }
      })
      assert.equal(gatedConnections.statusCode, 401)

      const weak = await app.inject({
        method: 'POST',
        url: '/api/auth/bootstrap',
        payload: { username: 'owner', password: 'short' }
      })
      assert.equal(weak.statusCode, 400)

      const bootstrap = await app.inject({
        method: 'POST',
        url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      })
      assert.equal(bootstrap.statusCode, 201)
      assert.equal(bootstrap.json().user.role, 'admin')
      const ownerCookie = cookie(bootstrap)

      const duplicateBootstrap = await app.inject({
        method: 'POST',
        url: '/api/auth/bootstrap',
        payload: { username: 'other', password: 'another secure password' }
      })
      assert.equal(duplicateBootstrap.statusCode, 409)

      const wrong = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'Owner', password: 'not the password' }
      })
      assert.equal(wrong.statusCode, 401)
      assert.equal(wrong.json().error, 'Invalid username or password')

      const status = await app.inject({
        method: 'GET',
        url: '/api/auth/status',
        headers: { cookie: ownerCookie }
      })
      assert.equal(status.json().state, 'authenticated')
      assert.equal(status.json().user.username, 'Owner')

      const invalidConnections = await app.inject({
        method: 'POST',
        url: '/api/connections',
        headers: { cookie: ownerCookie },
        payload: { seeds: [] }
      })
      assert.equal(invalidConnections.statusCode, 400)

      const created = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie: ownerCookie },
        payload: { username: 'Reader', password: 'reader secure password', role: 'member' }
      })
      assert.equal(created.statusCode, 201)
      const memberId = created.json().user.id as string

      const memberLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'reader', password: 'reader secure password' }
      })
      assert.equal(memberLogin.statusCode, 200)
      const memberCookie = cookie(memberLogin)
      const forbidden = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie: memberCookie }
      })
      assert.equal(forbidden.statusCode, 403)

      const selfDisable = await app.inject({
        method: 'PATCH',
        url: `/api/users/${bootstrap.json().user.id}`,
        headers: { cookie: ownerCookie },
        payload: { disabled: true }
      })
      assert.equal(selfDisable.statusCode, 400)

      const selfReset = await app.inject({
        method: 'POST',
        url: `/api/users/${bootstrap.json().user.id}/password`,
        headers: { cookie: ownerCookie },
        payload: { password: 'new administrator password' }
      })
      assert.equal(selfReset.statusCode, 400)

      const disable = await app.inject({
        method: 'PATCH',
        url: `/api/users/${memberId}`,
        headers: { cookie: ownerCookie },
        payload: { disabled: true }
      })
      assert.equal(disable.statusCode, 204)
      const disabledSession = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie: memberCookie }
      })
      assert.equal(disabledSession.statusCode, 401)

      const passwordChange = await app.inject({
        method: 'POST',
        url: '/api/auth/password',
        headers: { cookie: ownerCookie },
        payload: {
          currentPassword: 'correct horse battery staple',
          newPassword: 'a new correct horse battery staple'
        }
      })
      assert.equal(passwordChange.statusCode, 204)
      const refreshedCookie = cookie(passwordChange)
      const revoked = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie: ownerCookie }
      })
      assert.equal(revoked.statusCode, 401)
      const refreshed = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie: refreshedCookie }
      })
      assert.equal(refreshed.statusCode, 200)

      const logout = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { cookie: refreshedCookie }
      })
      assert.equal(logout.statusCode, 204)
      const afterLogout = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie: refreshedCookie }
      })
      assert.equal(afterLogout.statusCode, 401)
    } finally {
      await app.close()
    }
  })

  it('requires a provisioned member to change password and remembers setup across sign-in and reset', async (t) => {
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    t.after(() => app.close())

    const temporary = 'temporary reader password'
    const permanent = 'permanent reader password'
    const resetPassword = 'administrator reset password'
    const setupUrl = '/api/auth/setup-complete'
    const preferencesUrl = '/api/me/preferences'
    const passwordRequired = { error: 'Password change required' }
    const owner = await app.inject({
      method: 'POST', url: '/api/auth/bootstrap',
      payload: { username: 'Owner', password: 'owner bootstrap password' }
    })
    assert.equal(owner.statusCode, 201)
    const ownerUser = { id: owner.json().user.id, username: 'Owner', role: 'admin', mustChangePassword: false, setupCompleted: true }
    assert.deepEqual(owner.json(), { user: ownerUser })
    const ownerHeaders = { cookie: cookie(owner) }

    const created = await app.inject({
      method: 'POST', url: '/api/users', headers: ownerHeaders,
      payload: { username: 'Reader', password: temporary, role: 'member' }
    })
    assert.equal(created.statusCode, 201)
    const memberId = created.json().user.id as string
    assert.ok(memberId)
    const forcedUser = { id: memberId, username: 'Reader', role: 'member', mustChangePassword: true, setupCompleted: false }
    const status = (cookie: string) => app.inject({ url: '/api/auth/status', headers: { cookie } })
    const login = (password: string) => app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: 'Reader', password }
    })
    const logout = (cookie: string) => app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } })

    const firstLogin = await login(temporary)
    assert.equal(firstLogin.statusCode, 200)
    assert.deepEqual(firstLogin.json(), { user: forcedUser })
    const firstCookie = cookie(firstLogin)
    const forcedStatus = await status(firstCookie)
    assert.equal(forcedStatus.statusCode, 200)
    assert.deepEqual(forcedStatus.json(), { state: 'authenticated', user: forcedUser })

    for (const { method, url, payload } of [
      { method: 'GET', url: preferencesUrl + '?readerTypography=1' },
      { method: 'GET', url: '/api/notes' },
      { method: 'GET', url: '/api/users' },
      { method: 'PATCH', url: `/api/users/${memberId}`, payload: { disabled: true } },
      { method: 'POST', url: setupUrl },
    ] as const) {
      const blocked = await app.inject({ method, url, headers: { cookie: firstCookie }, payload })
      assert.equal(blocked.statusCode, 403, `${method} ${url}`)
      assert.deepEqual(blocked.json(), passwordRequired, `${method} ${url}`)
    }
    // A separate address gives these requests their own login rate-limit budget.
    const loginWithCookie = (password: string) => app.inject({
      method: 'POST', url: '/api/auth/login', headers: { cookie: firstCookie },
      remoteAddress: '192.0.2.1', payload: { username: 'Reader', password }
    })
    const relogin = await loginWithCookie(temporary)
    assert.equal(relogin.statusCode, 200, relogin.body)
    assert.deepEqual(relogin.json(), { user: forcedUser })
    const reloginCookie = cookie(relogin)
    assert.ok(reloginCookie !== firstCookie, 'sign-in must issue a fresh session cookie')
    assert.deepEqual((await status(firstCookie)).json(), { state: 'authenticated', user: forcedUser },
      'successful sign-in must leave the presented temporary session valid')
    assert.deepEqual((await status(reloginCookie)).json(), { state: 'authenticated', user: forcedUser })

    const wrongLogin = await loginWithCookie('incorrect reader password')
    assert.equal(wrongLogin.statusCode, 401)
    assert.deepEqual(wrongLogin.json(), { error: 'Invalid username or password' })
    assert.equal(wrongLogin.headers['set-cookie'], undefined)
    assert.deepEqual((await status(firstCookie)).json(), { state: 'authenticated', user: forcedUser },
      'failed sign-in must leave the presented temporary session valid')

    const health = await app.inject({ url: '/api/health', headers: { cookie: firstCookie } })
    assert.equal(health.statusCode, 200)
    assert.deepEqual(health.json(), { ok: true })
    assert.deepEqual((await status(ownerHeaders.cookie)).json(), { state: 'authenticated', user: ownerUser })
    for (const url of [preferencesUrl, '/api/notes', '/api/users']) {
      assert.equal((await app.inject({ url, headers: ownerHeaders })).statusCode, 200, url)
    }

    const forcedLogout = await logout(firstCookie)
    assert.equal(forcedLogout.statusCode, 204)
    assert.deepEqual((await status(firstCookie)).json(), { state: 'anonymous' })
    const secondTemporaryLogin = await login(temporary)
    assert.equal(secondTemporaryLogin.statusCode, 200)
    const temporaryCookie = cookie(secondTemporaryLogin)
    const changePassword = (currentPassword: string, newPassword: string) => app.inject({
      method: 'POST', url: '/api/auth/password', headers: { cookie: temporaryCookie },
      payload: { currentPassword, newPassword }
    })
    const same = await changePassword(temporary, temporary)
    assert.equal(same.statusCode, 400)
    assert.deepEqual(same.json(), { error: 'Choose a password different from your current password' })
    assert.equal(same.headers['set-cookie'], undefined)
    const wrong = await changePassword('incorrect reader password', permanent)
    assert.equal(wrong.statusCode, 403)
    assert.deepEqual(wrong.json(), { error: 'Current password is incorrect' })
    assert.equal(wrong.headers['set-cookie'], undefined)
    assert.deepEqual((await status(temporaryCookie)).json(), { state: 'authenticated', user: forcedUser })

    const changed = await changePassword(temporary, permanent)
    assert.equal(changed.statusCode, 204, changed.body)
    const changedCookie = cookie(changed)
    assert.notEqual(changedCookie, temporaryCookie)
    assert.deepEqual((await status(temporaryCookie)).json(), { state: 'anonymous' })
    const setupUser = { ...forcedUser, mustChangePassword: false }
    assert.deepEqual((await status(changedCookie)).json(), { state: 'authenticated', user: setupUser })
    const memberHeaders = { cookie: changedCookie }
    const defaults = await app.inject({ url: preferencesUrl, headers: memberHeaders })
    assert.equal(defaults.statusCode, 200)
    assert.equal(defaults.json(), null)
    const notes = await app.inject({ url: '/api/notes', headers: memberHeaders })
    assert.equal(notes.statusCode, 200)
    assert.deepEqual(notes.json(), { notes: [] })
    const adminOnly = await app.inject({ url: '/api/users', headers: memberHeaders })
    assert.equal(adminOnly.statusCode, 403)
    assert.deepEqual(adminOnly.json(), { error: 'Administrator access required' })

    const unauthenticated = await app.inject({ method: 'POST', url: setupUrl })
    assert.equal(unauthenticated.statusCode, 401)
    const completedUser = { ...setupUser, setupCompleted: true }
    for (let attempt = 0; attempt < 2; attempt++) {
      const completed = await app.inject({ method: 'POST', url: setupUrl, headers: memberHeaders })
      assert.equal(completed.statusCode, 204)
      assert.equal(completed.body, '')
      assert.deepEqual((await status(changedCookie)).json(), { state: 'authenticated', user: completedUser })
    }
    const afterSkip = await app.inject({ url: preferencesUrl, headers: memberHeaders })
    assert.equal(afterSkip.statusCode, 200)
    assert.deepEqual(afterSkip.json(), defaults.json())
    assert.equal((await logout(changedCookie)).statusCode, 204)
    assert.deepEqual((await status(changedCookie)).json(), { state: 'anonymous' })
    assert.equal((await login(temporary)).statusCode, 401)
    const returning = await login(permanent)
    assert.equal(returning.statusCode, 200)
    assert.deepEqual(returning.json(), { user: completedUser })

    const reset = await app.inject({
      method: 'POST', url: `/api/users/${memberId}/password`, headers: ownerHeaders,
      payload: { password: resetPassword }
    })
    assert.equal(reset.statusCode, 204)
    assert.deepEqual((await status(cookie(returning))).json(), { state: 'anonymous' })
    const afterReset = await login(resetPassword)
    assert.equal(afterReset.statusCode, 200)
    const resetUser = { ...completedUser, mustChangePassword: true }
    assert.deepEqual(afterReset.json(), { user: resetUser })
    assert.deepEqual((await status(cookie(afterReset))).json(), { state: 'authenticated', user: resetUser })
  })

  it('keeps temporary sessions gated until a password change revokes them all', async (t) => {
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    t.after(() => app.close())

    const owner = await app.inject({
      method: 'POST', url: '/api/auth/bootstrap',
      payload: { username: 'Owner', password: 'owner bootstrap password' }
    })
    assert.equal(owner.statusCode, 201)
    const credentials = { username: 'Reader', password: 'temporary reader password' }
    const created = await app.inject({
      method: 'POST', url: '/api/users', headers: { cookie: cookie(owner) },
      payload: { ...credentials, role: 'member' }
    })
    assert.equal(created.statusCode, 201)
    const user = {
      id: created.json().user.id as string, username: 'Reader', role: 'member',
      mustChangePassword: true, setupCompleted: false
    }
    const initialLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: credentials })
    assert.equal(initialLogin.statusCode, 200, initialLogin.body)
    assert.deepEqual(initialLogin.json(), { user })
    const initialCookie = cookie(initialLogin)
    const temporaryCookies = [initialCookie]

    for (const url of ['/api/auth/login', '/%61pi/auth/login']) {
      await t.test(`signs in with a live temporary cookie at ${url}`, async () => {
        const login = await app.inject({
          method: 'POST', url, headers: { cookie: initialCookie }, payload: credentials
        })
        assert.equal(login.statusCode, 200, login.body)
        assert.deepEqual(login.json(), { user })
        const session = cookie(login)
        assert.ok(!temporaryCookies.includes(session), 'sign-in must issue a fresh session cookie')
        temporaryCookies.push(session)
      })
    }

    const status = (cookie: string) => app.inject({ url: '/api/auth/status', headers: { cookie } })
    for (const session of temporaryCookies) {
      assert.deepEqual((await status(session)).json(), { state: 'authenticated', user })
      for (const method of ['GET', 'POST'] as const) {
        const gated = await app.inject({
          method, url: '/api/notes', headers: { cookie: session },
          payload: method === 'POST' ? {} : undefined
        })
        assert.equal(gated.statusCode, 403, method)
        assert.deepEqual(gated.json(), { error: 'Password change required' }, method)
      }
    }

    const changed = await app.inject({
      method: 'POST', url: '/api/auth/password', headers: { cookie: initialCookie },
      payload: { currentPassword: credentials.password, newPassword: 'permanent reader password' }
    })
    assert.equal(changed.statusCode, 204, changed.body)
    const changedCookie = cookie(changed)
    assert.ok(!temporaryCookies.includes(changedCookie), 'password change must issue a fresh session cookie')
    for (const session of temporaryCookies) {
      assert.deepEqual((await status(session)).json(), { state: 'anonymous' })
    }
    assert.deepEqual((await status(changedCookie)).json(), {
      state: 'authenticated', user: { ...user, mustChangePassword: false }
    })
  })

  it('issues a fresh cookie when a member with a permanent password signs in with a session', async (t) => {
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    t.after(() => app.close())

    const owner = await app.inject({
      method: 'POST', url: '/api/auth/bootstrap',
      payload: { username: 'Owner', password: 'owner bootstrap password' }
    })
    assert.equal(owner.statusCode, 201)
    const memberCookie = await provisionMemberSession(app, cookie(owner))
    const currentStatus = await app.inject({ url: '/api/auth/status', headers: { cookie: memberCookie } })
    assert.equal(currentStatus.statusCode, 200)
    const { state, user } = currentStatus.json()
    assert.equal(state, 'authenticated')
    assert.equal(user.mustChangePassword, false)

    const login = await app.inject({
      method: 'POST', url: '/api/auth/login', headers: { cookie: memberCookie },
      payload: { username: user.username, password: 'reader permanent password' }
    })
    assert.equal(login.statusCode, 200, login.body)
    assert.deepEqual(login.json(), { user })
    const newCookie = cookie(login)
    assert.ok(newCookie !== memberCookie, 'sign-in must issue a fresh session cookie')
    const newStatus = await app.inject({ url: '/api/auth/status', headers: { cookie: newCookie } })
    assert.equal(newStatus.statusCode, 200)
    assert.deepEqual(newStatus.json(), { state: 'authenticated', user })
  })

  it('lets a member who must change the password sign in fresh on another device', async (t) => {
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    t.after(() => app.close())

    const owner = await app.inject({
      method: 'POST', url: '/api/auth/bootstrap',
      payload: { username: 'Owner', password: 'owner bootstrap password' }
    })
    assert.equal(owner.statusCode, 201)

    const credentials = { username: 'Reader', password: 'temporary reader password' }
    const created = await app.inject({
      method: 'POST', url: '/api/users', headers: { cookie: cookie(owner) },
      payload: { ...credentials, role: 'member' }
    })
    assert.equal(created.statusCode, 201)
    const memberId = created.json().user.id as string
    assert.ok(memberId)
    const user = { id: memberId, username: credentials.username, role: 'member', mustChangePassword: true, setupCompleted: false }

    const freshLogin = (payload: typeof credentials) => app.inject({ method: 'POST', url: '/api/auth/login', payload })
    const deviceA = await freshLogin(credentials)
    assert.equal(deviceA.statusCode, 200, 'device A should sign in with the temporary password')
    const deviceACookie = cookie(deviceA)

    const deviceB = await freshLogin(credentials)
    assert.equal(deviceB.statusCode, 200, 'device B should sign in without a session cookie')
    assert.deepEqual(deviceB.json(), { user })
    const deviceBCookie = cookie(deviceB)
    assert.notEqual(deviceBCookie, deviceACookie)

    const blocked = await app.inject({ url: '/api/me/preferences', headers: { cookie: deviceBCookie } })
    assert.equal(blocked.statusCode, 403)
    assert.deepEqual(blocked.json(), { error: 'Password change required' })
    for (const sessionCookie of [deviceBCookie, deviceACookie]) {
      const status = await app.inject({ url: '/api/auth/status', headers: { cookie: sessionCookie } })
      assert.equal(status.statusCode, 200)
      assert.deepEqual(status.json(), { state: 'authenticated', user })
    }

    const wrongPassword = await freshLogin({ ...credentials, password: 'incorrect temporary password' })
    assert.equal(wrongPassword.statusCode, 401)
    assert.deepEqual(wrongPassword.json(), { error: 'Invalid username or password' })
    assert.equal(wrongPassword.headers['set-cookie'], undefined)
    const unknownUser = await freshLogin({ ...credentials, username: 'Unknown reader' })
    assert.equal(unknownUser.statusCode, 401)
    assert.deepEqual(unknownUser.json(), wrongPassword.json())
    assert.equal(unknownUser.headers['set-cookie'], undefined)

    const changed = await app.inject({
      method: 'POST', url: '/api/auth/password', headers: { cookie: deviceBCookie },
      payload: { currentPassword: credentials.password, newPassword: 'permanent reader password' }
    })
    assert.equal(changed.statusCode, 204)
  })
})

describe('authentication storage', () => {
  it('stores password hashes, expires sessions, and encrypts per-user secrets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-auth-'))
    const filename = join(dir, 'auth.sqlite')
    const key = randomBytes(32)
    const db = openDatabase(filename)
    let sessionToken: string
    try {
      const auth = new AuthService(db)
      const user = await auth.bootstrap('owner', 'correct horse battery staple')
      const passwordRow = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id) as {
        password_hash: string
      }
      assert.notEqual(passwordRow.password_hash, 'correct horse battery staple')
      assert.match(passwordRow.password_hash, /^\$argon2id\$/)

      sessionToken = auth.createSession(user.id)
      assert.ok(auth.authenticate(sessionToken))
      db.prepare('UPDATE sessions SET expires_at = 0').run()
      assert.equal(auth.authenticate(sessionToken), null)

      const secrets = new SecretStore(db, key)
      secrets.set(user.id, 'provider-token', 'super-secret-provider-token')
      assert.equal(secrets.has(user.id, 'provider-token'), true)
      assert.equal(secrets.get(user.id, 'provider-token'), 'super-secret-provider-token')
      assert.equal(secrets.get(user.id, 'missing'), null)
      secrets.remove(user.id, 'provider-token')
      assert.equal(secrets.has(user.id, 'provider-token'), false)
      assert.equal(secrets.get(user.id, 'provider-token'), null)
    } finally {
      db.close()
    }

    const bytes = await readFile(filename)
    assert.equal(bytes.includes(Buffer.from('super-secret-provider-token')), false)
    assert.equal(bytes.includes(Buffer.from(sessionToken)), false)
    await rm(dir, { recursive: true, force: true })
  })
})
