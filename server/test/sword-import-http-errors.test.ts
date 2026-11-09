import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { buildApp } from '../src/app.ts'
import { registerSources } from '../src/routes/sources.ts'
import { listCatalog, SWORD_DATA_DIR } from '../src/sword.ts'

// A stored ZIP containing the real CrossWire configuration and no module data.
// Deliberately incomplete archives must never reach native module registration.
function configOnlyZip(config: Buffer): Buffer {
  const name = Buffer.from('mods.d/asv.conf')
  let checksum = 0xffffffff
  for (const byte of config) {
    checksum ^= byte
    for (let bit = 0; bit < 8; bit += 1) checksum = (checksum >>> 1) ^ ((checksum & 1) ? 0xedb88320 : 0)
  }
  checksum = (checksum ^ 0xffffffff) >>> 0
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(checksum, 14)
  local.writeUInt32LE(config.length, 18)
  local.writeUInt32LE(config.length, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt32LE(checksum, 16)
  central.writeUInt32LE(config.length, 20)
  central.writeUInt32LE(config.length, 24)
  central.writeUInt16LE(name.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + name.length, 12)
  end.writeUInt32LE(local.length + name.length + config.length, 16)
  return Buffer.concat([local, name, config, central, name, end])
}

async function installedFiles(): Promise<string[]> {
  try {
    return (await readdir(SWORD_DATA_DIR, { recursive: true })).sort()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

describe('real HTTP SWORD import failure isolation', () => {
  for (const kind of ['non-ZIP bytes', 'truncated ZIP', 'missing configured data'] as const) {
    it(`rejects ${kind} as a client error without installing any files or catalog entries`, async () => {
      const app = await buildApp({
        databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
      })
      await registerSources(app)
      try {
        const bootstrap = await app.inject({
          method: 'POST', url: '/api/auth/bootstrap',
          payload: { username: 'ImportTester', password: 'independent import regression password' }
        })
        assert.equal(bootstrap.statusCode, 201)
        const session = bootstrap.cookies.find((cookie) => cookie.name === 'machaira_session')
        assert.ok(session)
        const beforeCatalog = await listCatalog()
        const beforeFiles = await installedFiles()
        const config = await readFile(new URL('./fixtures/sword-import/asv.conf', import.meta.url))
        const validZip = configOnlyZip(config)
        const archive = kind === 'non-ZIP bytes' ? Buffer.from('This is not a ZIP archive')
          : kind === 'truncated ZIP' ? validZip.subarray(0, validZip.length - 12) : validZip
        const boundary = 'machaira-independent-import-boundary'
        const payload = Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ASV.zip"\r\nContent-Type: application/zip\r\n\r\n`),
          archive, Buffer.from(`\r\n--${boundary}--\r\n`)
        ])
        const response = await app.inject({
          method: 'POST', url: '/api/sources/import', payload,
          headers: { cookie: `${session.name}=${session.value}`, 'content-type': `multipart/form-data; boundary=${boundary}` }
        })
        assert.deepEqual(await installedFiles(), beforeFiles)
        assert.deepEqual(await listCatalog(), beforeCatalog)
        assert.equal(response.statusCode, 400, response.body)
        assert.equal(typeof response.json<{ error: unknown }>().error, 'string')
        if (kind === 'missing configured data') assert.match(response.json<{ error: string }>().error, /missing its configured data files/)
      } finally {
        await app.close()
      }
    })
  }
})
