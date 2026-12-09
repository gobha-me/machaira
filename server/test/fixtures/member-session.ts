import assert from 'node:assert/strict'
import type { FastifyInstance } from 'fastify'
import { SESSION_COOKIE } from '../../src/auth.ts'

export async function provisionMemberSession(app: FastifyInstance, ownerCookie: string, username = 'Reader'): Promise<string> {
  const credentials = { username, password: 'reader secure password' }
  const provisioned = await app.inject({
    method: 'POST', url: '/api/users', headers: { cookie: ownerCookie },
    payload: { ...credentials, role: 'member' }
  })
  assert.equal(provisioned.statusCode, 201)

  const login = await app.inject({
    method: 'POST', url: '/api/auth/login', payload: credentials
  })
  assert.equal(login.statusCode, 200)
  const temporarySession = login.cookies.find(({ name }) => name === SESSION_COOKIE)
  assert.ok(temporarySession)

  const changed = await app.inject({
    method: 'POST', url: '/api/auth/password',
    headers: { cookie: `${SESSION_COOKIE}=${temporarySession.value}` },
    payload: { currentPassword: credentials.password, newPassword: 'reader permanent password' }
  })
  assert.equal(changed.statusCode, 204)
  const session = changed.cookies.find(({ name }) => name === SESSION_COOKIE)
  assert.ok(session)
  assert.notEqual(session.value, temporarySession.value)
  return `${SESSION_COOKIE}=${session.value}`
}
