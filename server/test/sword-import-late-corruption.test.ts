import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import yauzl from 'yauzl'
import { buildApp } from '../src/app.js'
import { registerSources } from '../src/routes/sources.js'
import { listCatalog, SWORD_DATA_DIR } from '../src/sword.js'

// Keep the real module configuration and ZIP directory intact at open time.
// The damaged second entry must fail extraction before native registration.
function lateCorruptionZip(config: Buffer, kind: 'central directory' | 'local header'): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  const entries: Array<[string, Buffer]> = [
    ['mods.d/asv.conf', config],
    ['modules/texts/ztext/asv/ot.bzz', Buffer.from('unreachable module data')]
  ]
  for (const [index, [path, content]] of entries.entries()) {
    const name = Buffer.from(path)
    const data = Buffer.from(content)
    let checksum = 0xffffffff
    for (const byte of data) {
      checksum ^= byte
      for (let bit = 0; bit < 8; bit += 1) checksum = (checksum >>> 1) ^ ((checksum & 1) ? 0xedb88320 : 0)
    }
    checksum = (checksum ^ 0xffffffff) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(index === 1 && kind === 'local header' ? 0 : 0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(index === 1 && kind === 'central directory' ? 0 : 0x02014b50)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, data)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(2, 8)
  end.writeUInt16LE(2, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

async function installedFiles(): Promise<Array<[string, string | null]>> {
  try {
    const paths = (await readdir(SWORD_DATA_DIR, { recursive: true })).sort()
    return await Promise.all(paths.map(async (path): Promise<[string, string | null]> => {
      const target = join(SWORD_DATA_DIR, path)
      const digest = (await lstat(target)).isDirectory()
        ? null : createHash('sha256').update(await readFile(target)).digest('hex')
      return [path, digest]
    }))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

describe('late ZIP corruption during real HTTP SWORD import', () => {
  for (const kind of ['central directory', 'local header'] as const) {
    it(`returns HTTP 400 without partial installation for a corrupt second ${kind}`, async () => {
      const config = await readFile(new URL('./fixtures/sword-import/asv.conf', import.meta.url))
      const archive = lateCorruptionZip(config, kind)
      // Prove this fixture passes initial opening and has a readable first entry.
      const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
        yauzl.fromBuffer(archive, { lazyEntries: true }, (error, opened) => {
          if (error || !opened) reject(error ?? new Error('ZIP was not opened'))
          else resolve(opened)
        })
      })
      try {
        assert.equal(zip.entryCount, 2)
        const firstEntry = await new Promise<yauzl.Entry>((resolve, reject) => {
          zip.once('error', reject)
          zip.once('entry', resolve)
          zip.readEntry()
        })
        assert.equal(firstEntry.fileName, 'mods.d/asv.conf')
        const stream = await new Promise<Readable>((resolve, reject) => {
          zip.openReadStream(firstEntry, (error, opened) => {
            if (error || !opened) reject(error ?? new Error('First ZIP entry was not readable'))
            else resolve(opened)
          })
        })
        const chunks: Buffer[] = []
        for await (const chunk of stream) chunks.push(Buffer.from(chunk))
        assert.deepEqual(Buffer.concat(chunks), config)
      } finally {
        zip.close()
      }
      const app = await buildApp({
        databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
      })
      await registerSources(app)
      try {
        const bootstrap = await app.inject({
          method: 'POST', url: '/api/auth/bootstrap',
          payload: { username: 'LateZipTester', password: 'independent late ZIP regression password' }
        })
        assert.equal(bootstrap.statusCode, 201)
        const session = bootstrap.cookies.find((cookie) => cookie.name === 'machaira_session')
        assert.ok(session)
        const beforeCatalog = await listCatalog()
        const beforeFiles = await installedFiles()
        const boundary = 'machaira-late-corruption-boundary'
        const response = await app.inject({
          method: 'POST', url: '/api/sources/import',
          headers: { cookie: `${session.name}=${session.value}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
          payload: Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ASV.zip"\r\nContent-Type: application/zip\r\n\r\n`),
            archive, Buffer.from(`\r\n--${boundary}--\r\n`)
          ])
        })
        assert.deepEqual(await installedFiles(), beforeFiles)
        assert.deepEqual(await listCatalog(), beforeCatalog)
        assert.equal(response.statusCode, 400, response.body)
        assert.equal(typeof response.json<{ error: unknown }>().error, 'string')
      } finally {
        await app.close()
      }
    })
  }
})
