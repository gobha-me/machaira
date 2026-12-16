import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { buildApp } from '../src/app.js'
import { registerSources } from '../src/routes/sources.js'
import { importSwordZip, SwordImportError } from '../src/sword-import.js'

describe('SWORD import filesystem error classification', () => {
  it('preserves the real ENOENT error when the uploaded archive cannot be opened', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'machaira-import-filesystem-'))
    try {
      const missing = join(scratch, 'missing.zip')
      await assert.rejects(importSwordZip(missing), (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.equal((error as NodeJS.ErrnoException).code, 'ENOENT')
        assert.equal(error instanceof SwordImportError, false)
        return true
      })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  it('returns HTTP 500 when the actual upload temporary directory is unusable', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'machaira-import-storage-'))
    const blocked = join(scratch, 'file-instead-of-directory')
    await writeFile(blocked, 'occupied')
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    await registerSources(app)
    try {
      const bootstrap = await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'StorageTester', password: 'independent storage regression password' }
      })
      assert.equal(bootstrap.statusCode, 201)
      const session = bootstrap.cookies.find((entry) => entry.name === 'machaira_session')
      assert.ok(session)
      const boundary = 'machaira-storage-error-boundary'
      const previousTmp = process.env.TMPDIR
      try {
        process.env.TMPDIR = blocked
        const response = await app.inject({
          method: 'POST', url: '/api/sources/import',
          headers: {
            cookie: `${session.name}=${session.value}`,
            'content-type': `multipart/form-data; boundary=${boundary}`
          },
          payload: Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ASV.zip"\r\nContent-Type: application/zip\r\n\r\nnot a ZIP\r\n--${boundary}--\r\n`)
        })
        assert.equal(response.statusCode, 500, response.body)
        assert.equal(response.json<{ code: string }>().code, 'ENOTDIR')
      } finally {
        if (previousTmp === undefined) delete process.env.TMPDIR
        else process.env.TMPDIR = previousTmp
      }
    } finally {
      await app.close()
      await rm(scratch, { recursive: true, force: true })
    }
  })
})
