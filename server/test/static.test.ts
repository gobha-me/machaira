import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { buildApp } from '../src/app.ts'

describe('production static application', () => {
  it('serves client assets publicly while keeping API routes protected', async () => {
    const clientPath = await mkdtemp(join(tmpdir(), 'machaira-client-'))
    await mkdir(join(clientPath, 'assets'))
    await writeFile(join(clientPath, 'index.html'), '<main>Sword client</main>')
    await writeFile(join(clientPath, 'assets', 'app.js'), 'globalThis.sword = true')

    const app = await buildApp({
      databasePath: ':memory:',
      secretKey: randomBytes(32),
      logger: false,
      registerFeatureRoutes: false,
      clientPath
    })
    await app.ready()

    try {
      const index = await app.inject({ method: 'GET', url: '/' })
      assert.equal(index.statusCode, 200)
      assert.match(index.body, /Sword client/)
      assert.match(index.headers['content-type'] ?? '', /^text\/html/)

      const asset = await app.inject({ method: 'GET', url: '/assets/app.js' })
      assert.equal(asset.statusCode, 200)
      assert.match(asset.body, /globalThis\.sword/)

      const missingPage = await app.inject({ method: 'GET', url: '/missing' })
      assert.equal(missingPage.statusCode, 404)

      const protectedApi = await app.inject({ method: 'GET', url: '/api/missing' })
      assert.equal(protectedApi.statusCode, 401)
    } finally {
      await app.close()
      await rm(clientPath, { recursive: true, force: true })
    }
  })

  it('serves the client favicon at the linked and default browser URLs', async (t) => {
    const clientPath = await mkdtemp(join(tmpdir(), 'machaira-client-'))
    t.after(() => rm(clientPath, { recursive: true, force: true }))

    await copyFile(new URL('../../client/index.html', import.meta.url), join(clientPath, 'index.html'))
    await copyFile(new URL('../../client/public/favicon.svg', import.meta.url), join(clientPath, 'favicon.svg'))

    const app = await buildApp({
      databasePath: ':memory:',
      secretKey: randomBytes(32),
      logger: false,
      registerFeatureRoutes: false,
      clientPath
    })
    t.after(() => app.close())

    const index = await app.inject({ method: 'GET', url: '/' })
    assert.equal(index.statusCode, 200)
    const iconLink = index.body.match(/<link\b[^>]*\brel=["']icon["'][^>]*>/i)
    assert.ok(iconLink, 'expected the page to link to a favicon')
    assert.match(iconLink[0], /\bhref=["']\/favicon\.svg["']/)

    const linkedIcon = await app.inject({ method: 'GET', url: '/favicon.svg' })
    assert.equal(linkedIcon.statusCode, 200)
    assert.match(linkedIcon.headers['content-type'] ?? '', /^image\/svg\+xml\b/)
    assert.match(linkedIcon.body, /^<svg\b/)

    const defaultIcon = await app.inject({ method: 'GET', url: '/favicon.ico' })
    assert.equal(defaultIcon.statusCode, 200)
    assert.match(defaultIcon.headers['content-type'] ?? '', /^image\/svg\+xml\b/)
    assert.equal(defaultIcon.body, linkedIcon.body)
  })
})
