import { createHash, randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const DIGEST_BYTES = 32
const HEADER_BYTES = DIGEST_BYTES + 4
const MAX_METADATA_BYTES = 256 * 1024
const MAX_MODULES = 256
const CACHE_KEY = /^[A-Za-z0-9_-]{43}$/
const STAGING_FILE = /^\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const AUDIO_CONTENT_TYPE = /^audio\/[a-z0-9!#$&^_.+-]+$/
const directoryOperations = new Map<string, Promise<void>>()
// Only active lookups and flights are tracked. Instances sharing a directory
// see the same removals without retaining old translation names.
const directoryModuleAccess = new Map<string, Map<string, Set<ModuleAccess>>>()
let lastAccessMs = 0

interface CacheFile {
  key: string
  size: number
  mtimeMs: number
}

export interface TtsAudio {
  audio: Buffer
  contentType: string
}

interface Associations {
  modules: Set<string>
  incomplete: boolean
}

interface StoredAudio extends TtsAudio {
  associations: Associations
}

interface ModuleAccess {
  current: boolean
  release(): void
}

interface Flight {
  controller: AbortController
  modules: Map<string, ModuleAccess>
  associationsIncomplete: boolean
  subscribers: number
  persisting: boolean
  result: Promise<TtsAudio>
}

export function isTtsCacheModule(module: unknown): module is string {
  return typeof module === 'string' && module.length > 0 && module.length <= 128
    && module.trim() === module && !Array.from(module).some((char) => (char.codePointAt(0) ?? 0) < 32)
}

function associate(associations: Associations, module: string | undefined): void {
  const { modules } = associations
  if (!isTtsCacheModule(module) || (modules.size >= MAX_MODULES && !modules.has(module))) {
    associations.incomplete = true
    return
  }
  modules.add(module)
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

async function fileInfo(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (!isMissing(error)) throw error
  })
}

async function removeFile(path: string): Promise<void> {
  await unlink(path).catch((error: unknown) => {
    if (!isMissing(error)) throw error
  })
}

function nextAccessTime(): number {
  // Distinguish accesses in the same clock tick and keep ordering through restarts.
  lastAccessMs = Math.max(Date.now(), Math.ceil(lastAccessMs) + 1)
  return lastAccessMs / 1000
}

// One instance per service. The supplied directory belongs to the app data
// volume. Callers must resolve and authorize the effective provider first.
export class TtsAudioCache {
  private readonly flights = new Map<string, Flight>()
  private readonly directory: string
  private readonly maxTotalBytes?: number
  private readonly ready: Promise<void>

  constructor(
    directory: string,
    private readonly maxAudioBytes: number,
    { maxTotalBytes }: { maxTotalBytes?: number } = {}
  ) {
    if (maxTotalBytes !== undefined && (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 0)) {
      throw new RangeError('maxTotalBytes must be a non-negative safe integer')
    }
    this.directory = resolve(directory)
    this.maxTotalBytes = maxTotalBytes
    this.ready = this.withDirectory(() => this.initialize()).catch(() => undefined)
  }

  getOrCreate(
    key: string,
    module: string | undefined,
    signal: AbortSignal | undefined,
    generate: (signal?: AbortSignal) => Promise<TtsAudio>
  ): Promise<TtsAudio> {
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (!CACHE_KEY.test(key)) return generate(signal)
    let flight = this.flights.get(key)
    if (!flight) {
      const controller = new AbortController()
      // The microtask runs after the flight is registered and the first
      // subscriber has recorded its translation.
      const started: Flight = {
        controller, modules: new Map(), associationsIncomplete: false,
        subscribers: 0, persisting: false,
        result: Promise.resolve().then(() => this.loadOrGenerate(key, started, generate))
      }
      this.flights.set(key, started)
      flight = started
    }
    const knownModule = isTtsCacheModule(module)
    if (knownModule && flight.modules.size === MAX_MODULES && !flight.modules.has(module)) {
      for (const [name, access] of flight.modules) {
        if (access.current) continue
        access.release()
        flight.modules.delete(name)
      }
    }
    if (knownModule && (flight.modules.size < MAX_MODULES || flight.modules.has(module))) {
      const previous = flight.modules.get(module)
      if (!previous?.current) {
        previous?.release()
        flight.modules.set(module, this.trackModule(module))
      }
    } else {
      flight.associationsIncomplete = true
    }
    return this.subscribe(key, flight, signal)
  }

  async withModuleAdmission<T>(module: string, run: (current: () => boolean) => Promise<T>): Promise<T> {
    const access = this.trackModule(module)
    try {
      return await run(() => access.current)
    } finally {
      access.release()
    }
  }

  private trackModule(module: string): ModuleAccess {
    const modules = directoryModuleAccess.get(this.directory) ?? new Map<string, Set<ModuleAccess>>()
    const requests = modules.get(module) ?? new Set<ModuleAccess>()
    const access: ModuleAccess = {
      current: true,
      release: () => {
        if (!requests.delete(access) || requests.size) return
        modules.delete(module)
        if (!modules.size) directoryModuleAccess.delete(this.directory)
      }
    }
    requests.add(access)
    modules.set(module, requests)
    directoryModuleAccess.set(this.directory, modules)
    return access
  }

  removeModule(module: string): Promise<void> {
    return this.withDirectory(async () => {
      const requests = directoryModuleAccess.get(this.directory)?.get(module)
      if (requests) {
        for (const access of requests) access.current = false
      }

      const names = await readdir(this.directory).catch((error: unknown) => {
        if (isMissing(error)) return []
        throw error
      })
      for (const key of names) {
        if (!CACHE_KEY.test(key)) continue
        const path = join(this.directory, key)
        const info = await fileInfo(path)
        if (!info?.isFile()) continue
        const entry = await this.read(key)
        if (!entry?.associations.modules.delete(module)) continue
        if (!entry.associations.modules.size) {
          await removeFile(path)
        } else if (!(await this.write(key, entry, info))) {
          throw new Error('Could not update cached audio associations')
        }
      }
    })
  }

  private subscribe(key: string, flight: Flight, signal?: AbortSignal): Promise<TtsAudio> {
    flight.subscribers += 1
    return new Promise((resolve, reject) => {
      const leave = () => {
        signal?.removeEventListener('abort', cancel)
        flight.subscribers -= 1
      }
      const cancel = () => {
        leave()
        if (flight.subscribers === 0 && !flight.persisting && this.flights.get(key) === flight) {
          this.flights.delete(key)
          flight.controller.abort()
        }
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', cancel, { once: true })
      void flight.result.then((audio) => {
        if (signal?.aborted) return
        leave()
        resolve(audio)
      }, (error: unknown) => {
        if (signal?.aborted) return
        leave()
        reject(error)
      })
    })
  }

  private async loadOrGenerate(
    key: string,
    flight: Flight,
    generate: (signal?: AbortSignal) => Promise<TtsAudio>
  ): Promise<TtsAudio> {
    const signal = flight.controller.signal
    try {
      signal.throwIfAborted()
      await this.ready
      signal.throwIfAborted()
      const hit = await this.withDirectory(async () => {
        const entry = await this.read(key, signal).catch(() => undefined)
        signal.throwIfAborted()
        if (!entry) return
        flight.persisting = true
        return { entry, reusable: await this.persistFlight(key, flight, entry, false) }
      })
      signal.throwIfAborted()
      if (hit?.reusable) return { audio: hit.entry.audio, contentType: hit.entry.contentType }
      if (hit) {
        // Playback needs a fresh synthesis when the cached audio cannot record its association.
        flight.persisting = false
        if (!flight.subscribers) flight.controller.abort()
        signal.throwIfAborted()
        return await generate(signal)
      }
      const audio = await generate(signal)
      signal.throwIfAborted()
      flight.persisting = true
      await this.withDirectory(async () => {
        // Another cache instance may have published this key during synthesis.
        const current = await this.read(key)
        const associations = current?.associations ?? { modules: new Set<string>(), incomplete: false }
        await this.persistFlight(key, flight, { ...audio, associations }, true)
      }).catch(() => undefined)
      return audio
    } finally {
      for (const access of flight.modules.values()) access.release()
      if (this.flights.get(key) === flight) this.flights.delete(key)
    }
  }

  private async persistFlight(key: string, flight: Flight, entry: StoredAudio, needsWrite: boolean): Promise<boolean> {
    const { associations } = entry
    for (;;) {
      const members = associations.modules.size
      const incomplete = associations.incomplete
      let hasCurrentModule = false
      for (const [module, access] of flight.modules) {
        if (!access.current) continue
        hasCurrentModule = true
        associate(associations, module)
      }
      associations.incomplete ||= flight.associationsIncomplete
      // A flight with only removed translations can still deliver its audio.
      const removed = flight.modules.size > 0 && !hasCurrentModule
      const unchanged = associations.modules.size === members && associations.incomplete === incomplete
      if (removed || (!needsWrite && unchanged)) {
        // Close the flight before yielding so later subscribers check the saved associations.
        if (this.flights.get(key) === flight) this.flights.delete(key)
        return true
      }
      if (!(await this.write(key, entry))) return false
      needsWrite = false
    }
  }

  private withDirectory<T>(run: () => Promise<T>): Promise<T> {
    const result = (directoryOperations.get(this.directory) ?? Promise.resolve()).then(run)
    const settled = result.then(() => undefined, () => undefined)
    directoryOperations.set(this.directory, settled)
    void settled.then(() => {
      if (directoryOperations.get(this.directory) === settled) directoryOperations.delete(this.directory)
    })
    return result
  }

  private async initialize(): Promise<void> {
    const names = await readdir(this.directory)
    for (const name of names) {
      if (!STAGING_FILE.test(name)) continue
      const path = join(this.directory, name)
      if ((await fileInfo(path).catch(() => undefined))?.isFile()) {
        await removeFile(path).catch(() => undefined)
      }
    }
    if (this.maxTotalBytes !== undefined) {
      await this.evict(await this.scanFiles(names), this.maxTotalBytes)
    }
  }

  private async scanFiles(names: string[]): Promise<CacheFile[]> {
    const files: CacheFile[] = []
    for (const key of names) {
      if (!CACHE_KEY.test(key)) continue
      const info = await fileInfo(join(this.directory, key))
      if (!info?.isFile()) continue
      // Unreadable records still occupy disk space until replaced or evicted.
      files.push({ key, size: info.size, mtimeMs: info.mtimeMs })
      lastAccessMs = Math.max(lastAccessMs, info.mtimeMs)
    }
    return files
  }

  private async evict(files: CacheFile[], limit: number): Promise<void> {
    let bytes = files.reduce((sum, file) => sum + file.size, 0)
    if (bytes <= limit) return
    files.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.key < b.key ? -1 : Number(a.key > b.key)))
    for (const file of files) {
      await removeFile(join(this.directory, file.key))
      bytes -= file.size
      if (bytes <= limit) return
    }
  }

  private async read(key: string, signal?: AbortSignal): Promise<StoredAudio | undefined> {
    signal?.throwIfAborted()
    const path = join(this.directory, key)
    try {
      if (this.maxTotalBytes !== undefined && !(await fileInfo(path))?.isFile()) return undefined
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const info = await file.stat()
        if (!info.isFile() || info.size <= HEADER_BYTES || info.size > HEADER_BYTES + MAX_METADATA_BYTES + this.maxAudioBytes) {
          return undefined
        }
        const raw = Buffer.alloc(info.size)
        for (let offset = 0; offset < raw.length;) {
          const { bytesRead } = await file.read(raw, offset, raw.length - offset, offset)
          if (!bytesRead) return undefined
          offset += bytesRead
        }
        const expected = raw.subarray(0, DIGEST_BYTES)
        if (!createHash('sha256').update(raw.subarray(DIGEST_BYTES)).digest().equals(expected)) return undefined
        const metadataBytes = raw.readUInt32BE(DIGEST_BYTES)
        const start = HEADER_BYTES + metadataBytes
        if (!metadataBytes || metadataBytes > MAX_METADATA_BYTES || start >= raw.length || raw.length - start > this.maxAudioBytes) {
          return undefined
        }
        const meta = JSON.parse(raw.toString('utf8', HEADER_BYTES, start)) as {
          contentType?: unknown; modules?: unknown; associationsIncomplete?: unknown
        } | null
        if (!meta || typeof meta.contentType !== 'string' || !AUDIO_CONTENT_TYPE.test(meta.contentType)
          || !Array.isArray(meta.modules) || meta.modules.length > MAX_MODULES || !meta.modules.every(isTtsCacheModule)
          || typeof meta.associationsIncomplete !== 'boolean') {
          return undefined
        }
        if (this.maxTotalBytes !== undefined && signal && !signal.aborted) {
          await file.utimes(info.atimeMs / 1000, nextAccessTime()).catch(() => undefined)
        }
        return {
          contentType: meta.contentType, audio: raw.subarray(start),
          associations: { modules: new Set(meta.modules), incomplete: meta.associationsIncomplete }
        }
      } finally {
        await file.close()
      }
    } catch (error) {
      if (isMissing(error) || error instanceof SyntaxError) return undefined
      throw error
    }
  }

  private async write(key: string, entry: StoredAudio, times?: Pick<Stats, 'atimeMs' | 'mtimeMs'>): Promise<boolean> {
    if (!entry.audio.length || entry.audio.length > this.maxAudioBytes || !AUDIO_CONTENT_TYPE.test(entry.contentType)) {
      return false
    }
    const metadata = Buffer.from(JSON.stringify({
      contentType: entry.contentType, modules: [...entry.associations.modules].sort(),
      associationsIncomplete: entry.associations.incomplete
    }))
    if (metadata.length > MAX_METADATA_BYTES) return false
    const limit = times ? undefined : this.maxTotalBytes
    if (limit !== undefined && HEADER_BYTES + metadata.length + entry.audio.length > limit) return false
    const header = Buffer.alloc(HEADER_BYTES)
    header.writeUInt32BE(metadata.length, DIGEST_BYTES)
    const digest = createHash('sha256')
      .update(header.subarray(DIGEST_BYTES)).update(metadata).update(entry.audio).digest()
    digest.copy(header)
    return this.publish(key, Buffer.concat([header, metadata, entry.audio]), limit, times)
  }

  private async publish(
    key: string, record: Buffer, limit: number | undefined, times?: Pick<Stats, 'atimeMs' | 'mtimeMs'>
  ): Promise<boolean> {
    const target = join(this.directory, key)
    const stage = join(this.directory, '.' + randomUUID())
    let staged = false
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const existing = limit === undefined ? undefined : await fileInfo(target)
      if (existing && !existing.isFile()) return false
      const file = await open(stage, 'wx', 0o600)
      staged = true
      let others: CacheFile[] = []
      try {
        await file.writeFile(record)
        if (times) {
          await file.utimes(times.atimeMs / 1000, times.mtimeMs / 1000)
        } else if (limit !== undefined) {
          others = (await this.scanFiles(await readdir(this.directory))).filter((entry) => entry.key !== key)
          const accessed = nextAccessTime()
          await file.utimes(accessed, accessed)
        }
        await file.sync()
      } finally {
        await file.close()
      }
      if (limit !== undefined) await this.evict(others, limit - record.length)
      await rename(stage, target)
      staged = false
      return true
    } catch {
      return false
    } finally {
      if (staged) await removeFile(stage).catch(() => undefined)
    }
  }
}
