import { createHash, randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, statfs, unlink, type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const DIGEST_BYTES = 32
const HEADER_BYTES = DIGEST_BYTES + 4
const MAX_METADATA_BYTES = 256 * 1024
const USAGE_READ_BYTES = 1024 * 1024
const USAGE_READERS = 4
const MAX_MODULES = 256
const CACHE_KEY = /^[A-Za-z0-9_-]{43}$/
const STAGING_FILE = /^\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const AUDIO_CONTENT_TYPE = /^audio\/[a-z0-9!#$&^_.+-]+$/
const directoryOperations = new Map<string, Promise<void>>()
// Only active lookups and flights are tracked. Instances sharing a directory
// see the same removals without retaining old translation names.
const directoryAccess = new Map<string, Map<string | undefined, Set<CacheAccess>>>()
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

interface VoiceUsage {
  voice: string | null
  bytes: number
}

export interface TtsCacheUsage {
  totalBytes: number
  voices: VoiceUsage[]
  translations: { module: string; bytes: number; reclaimableBytes: number; voices: VoiceUsage[] }[]
}

export type ConfirmedCacheBytes = number | 'unknown'

export class TtsCacheConfirmationRequired extends Error {
  constructor(readonly reclaimableBytes: number | null, readonly usage: TtsCacheUsage | null) {
    super('Confirm speech cache removal')
  }
}

interface Associations {
  modules: Set<string>
  incomplete: boolean
}

interface EntryMetadata {
  contentType: string
  associations: Associations
  voice?: string
}

interface StoredAudio extends EntryMetadata {
  audio: Buffer
}

interface CacheAccess {
  current: boolean
  flight?: CacheAccess
  translationsIncomplete?: boolean
  release(): void
}

interface Flight {
  controller: AbortController
  access: CacheAccess
  modules: Map<string, CacheAccess>
  subscribers: number
  persisting: boolean
  result: Promise<TtsAudio>
}

export function isTtsCacheModule(module: unknown): module is string {
  return typeof module === 'string' && module.length > 0 && module.length <= 128
    && module.trim() === module && !Array.from(module).some((char) => (char.codePointAt(0) ?? 0) < 32)
}

function isVoiceLabel(voice: unknown): voice is string {
  return typeof voice === 'string' && voice.length > 0 && voice.length <= 200 && voice.trim() === voice
    && !Array.from(voice).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
}

function addVoiceBytes(voices: Map<string | null, number>, voice: string | null, size: number): void {
  voices.set(voice, (voices.get(voice) ?? 0) + size)
}

function voiceBreakdown(voices: Map<string | null, number>): VoiceUsage[] {
  return [...voices].sort(([a], [b]) => a === null ? 1 : b === null ? -1 : a.localeCompare(b))
    .map(([voice, bytes]) => ({ voice, bytes }))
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

async function readFully(file: FileHandle, buffer: Buffer, length: number, position: number): Promise<boolean> {
  for (let offset = 0; offset < length;) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset)
    if (!bytesRead) return false
    offset += bytesRead
  }
  return true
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
    { maxTotalBytes, initialize = true }: { maxTotalBytes?: number; initialize?: boolean } = {}
  ) {
    if (maxTotalBytes !== undefined && (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 0)) {
      throw new RangeError('maxTotalBytes must be a non-negative safe integer')
    }
    this.directory = resolve(directory)
    this.maxTotalBytes = maxTotalBytes
    this.ready = initialize ? this.withDirectory(() => this.initialize()).catch(() => undefined) : Promise.resolve()
  }

  getOrCreate(
    key: string,
    module: string | undefined,
    signal: AbortSignal | undefined,
    generate: (signal?: AbortSignal) => Promise<TtsAudio>,
    voice?: string
  ): Promise<TtsAudio> {
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (!CACHE_KEY.test(key)) return generate(signal)
    const knownModule = isTtsCacheModule(module)
    let flight = this.flights.get(key)
    if (!flight?.access.current) {
      const controller = new AbortController()
      // The microtask runs after the flight is registered and the first
      // subscriber has recorded its translation.
      const started: Flight = {
        controller, access: this.trackAccess(), modules: new Map(),
        subscribers: 0, persisting: false,
        result: Promise.resolve().then(() => this.loadOrGenerate(key, started, generate, voice))
      }
      this.flights.set(key, started)
      flight = started
    }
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
        flight.modules.set(module, this.trackAccess(module, flight.access))
      }
    } else {
      flight.access.translationsIncomplete = true
    }
    return this.subscribe(key, flight, signal)
  }

  async withModuleAdmission<T>(module: string, run: (current: () => boolean) => Promise<T>): Promise<T> {
    const access = this.trackAccess(module)
    try {
      return await run(() => access.current)
    } finally {
      access.release()
    }
  }

  private trackAccess(module?: string, flight?: CacheAccess): CacheAccess {
    // The undefined key tracks the lifetime of flights, including those without a module.
    const modules = directoryAccess.get(this.directory) ?? new Map<string | undefined, Set<CacheAccess>>()
    const requests = modules.get(module) ?? new Set<CacheAccess>()
    const access: CacheAccess = {
      current: true,
      flight,
      release: () => {
        if (!requests.delete(access) || requests.size) return
        modules.delete(module)
        if (!modules.size) directoryAccess.delete(this.directory)
      }
    }
    requests.add(access)
    modules.set(module, requests)
    directoryAccess.set(this.directory, modules)
    return access
  }

  removeModule(module: string): Promise<void> {
    return this.withDirectory(() => this.removeModuleEntries(module))
  }

  withConfirmedModuleRemoval(
    module: string, confirmedBytes: number,
    remove: (cleanup: () => Promise<void>) => Promise<boolean>
  ): Promise<boolean> {
    // Called under the SWORD lock. Cache lookups and writes use the directory
    // queue only after releasing SWORD. Keep the recheck and cleanup in one turn.
    return this.withDirectory(async () => {
      await this.requireConfirmation(module, confirmedBytes)
      return remove(() => this.removeModuleEntries(module))
    })
  }

  getUsage(): Promise<TtsCacheUsage> {
    return this.withDirectory(() => this.measureUsage())
  }

  async checkDiskSpace(): Promise<{ lowSpace: boolean; availableBytes: number } | undefined> {
    if (this.maxTotalBytes === undefined) return
    const { bavail, bsize } = await statfs(this.directory)
    const availableBytes = bavail * bsize
    return { lowSpace: this.maxTotalBytes > availableBytes, availableBytes }
  }

  removeStaleStagingFiles(): Promise<void> {
    return this.withDirectory(async () => this.cleanStagingFiles(await this.listNames()))
  }

  clear(module?: string, confirmedBytes?: ConfirmedCacheBytes): Promise<{ cleared: boolean; usage: TtsCacheUsage | null }> {
    return this.withDirectory(async () => {
      await this.requireConfirmation(module, confirmedBytes)
      const removal = module === undefined ? this.removeAllEntries() : this.removeModuleEntries(module, true)
      const cleared = await removal.then(() => true, () => false)
      // A failed clear can have removed some entries. Read back the state before any queued writes.
      return { cleared, usage: await this.measureUsage().catch(() => null) }
    })
  }

  private async requireConfirmation(module: string | undefined, confirmedBytes: ConfirmedCacheBytes | undefined): Promise<void> {
    // Legacy calls omit confirmation. The Library can also confirm when usage is unavailable.
    if (typeof confirmedBytes !== 'number') return
    const usage = await this.measureUsage().catch(() => null)
    const reclaimableBytes = usage && (module === undefined
      ? usage.totalBytes
      : usage.translations.find(row => row.module === module)?.reclaimableBytes ?? 0)
    if (reclaimableBytes !== confirmedBytes) {
      throw new TtsCacheConfirmationRequired(reclaimableBytes, usage)
    }
  }

  private async listNames(): Promise<string[]> {
    const info = await fileInfo(this.directory)
    if (!info) return []
    if (!info.isDirectory()) throw new Error('Cache path must be a directory')
    return readdir(this.directory).catch((error: unknown) => {
      if (isMissing(error)) return []
      throw error
    })
  }

  private async measureUsage(): Promise<TtsCacheUsage> {
    let totalBytes = 0
    const voices = new Map<string | null, number>()
    const translations = new Map<string, { bytes: number; reclaimableBytes: number; voices: Map<string | null, number> }>()
    const keys = (await this.listNames()).filter(key => CACHE_KEY.test(key))
    const buffers = keys.slice(0, USAGE_READERS).map(() => Buffer.allocUnsafe(USAGE_READ_BYTES))
    for (let offset = 0; offset < keys.length; offset += USAGE_READERS) {
      // Drain every read in the batch before releasing the directory queue on failure.
      const batch = await Promise.allSettled(keys.slice(offset, offset + USAGE_READERS).map(async (key, index) => {
        const file = await this.scanFile(key)
        if (!file) return
        return { size: file.size, entry: await this.read(key, undefined, buffers[index]) }
      }))
      for (const result of batch) {
        if (result.status === 'rejected') throw result.reason
        if (!result.value) continue
        const { size, entry } = result.value
        const voice = entry?.voice ?? null
        totalBytes += size
        addVoiceBytes(voices, voice, size)
        const modules = entry?.associations.modules
        if (!modules) continue
        for (const module of modules) {
          const usage = translations.get(module) ?? { bytes: 0, reclaimableBytes: 0, voices: new Map<string | null, number>() }
          usage.bytes += size
          // removeModuleEntries unlinks the file only when it loses its last translation.
          if (modules.size === 1) usage.reclaimableBytes += size
          addVoiceBytes(usage.voices, voice, size)
          translations.set(module, usage)
        }
      }
    }
    return {
      totalBytes, voices: voiceBreakdown(voices),
      translations: [...translations].sort(([a], [b]) => a.localeCompare(b))
        .map(([module, { bytes, reclaimableBytes, voices }]) => ({ module, bytes, reclaimableBytes, voices: voiceBreakdown(voices) }))
    }
  }

  private async removeModuleEntries(module: string, clearActiveFlights = false): Promise<void> {
    const accessByModule = directoryAccess.get(this.directory)
    for (const access of accessByModule?.get(module) ?? []) {
      access.current = false
      // A cleared flight can finish playback, but cannot supply or save audio for new requests.
      if (clearActiveFlights && access.flight) access.flight.current = false
    }
    if (clearActiveFlights) {
      // An overflowed flight cannot prove it excludes the cleared translation.
      for (const access of accessByModule?.get(undefined) ?? []) {
        if (access.translationsIncomplete) access.current = false
      }
    }
    for (const key of await this.listNames()) {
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
  }

  private async removeAllEntries(): Promise<void> {
    for (const requests of directoryAccess.get(this.directory)?.values() ?? []) {
      for (const access of requests) access.current = false
    }
    let failed = false
    for (const name of await this.listNames()) {
      if (!CACHE_KEY.test(name) && !STAGING_FILE.test(name)) continue
      const path = join(this.directory, name)
      try {
        if ((await fileInfo(path))?.isFile()) await removeFile(path)
      } catch {
        failed = true
      }
    }
    if (failed) throw new Error('Could not remove all cached audio')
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
        if (flight.subscribers === 0 && !flight.persisting) {
          if (this.flights.get(key) === flight) this.flights.delete(key)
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
    generate: (signal?: AbortSignal) => Promise<TtsAudio>,
    voice?: string
  ): Promise<TtsAudio> {
    const signal = flight.controller.signal
    try {
      signal.throwIfAborted()
      await this.ready
      signal.throwIfAborted()
      const hit = await this.withDirectory(async () => {
        if (!flight.access.current) return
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
        if (!flight.access.current) return
        // Another cache instance may have published this key during synthesis.
        const current = await this.read(key)
        const associations = current?.associations ?? { modules: new Set<string>(), incomplete: false }
        await this.persistFlight(key, flight, { ...audio, associations, voice }, true)
      }).catch(() => undefined)
      return audio
    } finally {
      flight.access.release()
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
      associations.incomplete ||= flight.access.translationsIncomplete === true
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
    const names = await this.listNames()
    await this.cleanStagingFiles(names)
    if (this.maxTotalBytes !== undefined) {
      await this.evict(await this.scanFiles(names), this.maxTotalBytes)
    }
  }

  private async cleanStagingFiles(names: string[]): Promise<void> {
    for (const name of names) {
      if (!STAGING_FILE.test(name)) continue
      const path = join(this.directory, name)
      if ((await fileInfo(path).catch(() => undefined))?.isFile()) {
        await removeFile(path).catch(() => undefined)
      }
    }
  }

  private async scanFiles(names: string[]): Promise<CacheFile[]> {
    const files: CacheFile[] = []
    for (const key of names) {
      if (!CACHE_KEY.test(key)) continue
      const file = await this.scanFile(key)
      if (file) files.push(file)
    }
    return files
  }

  private async scanFile(key: string): Promise<CacheFile | undefined> {
    const info = await fileInfo(join(this.directory, key))
    if (!info?.isFile()) return
    // Unreadable records still occupy disk space until replaced or evicted.
    lastAccessMs = Math.max(lastAccessMs, info.mtimeMs)
    return { key, size: info.size, mtimeMs: info.mtimeMs }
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

  private read(key: string, signal?: AbortSignal): Promise<StoredAudio | undefined>
  private read(key: string, signal: undefined, buffer: Buffer): Promise<EntryMetadata | undefined>
  private async read(key: string, signal?: AbortSignal, buffer?: Buffer): Promise<EntryMetadata | StoredAudio | undefined> {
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
        const raw = buffer ?? Buffer.alloc(info.size)
        const firstBytes = Math.min(raw.length, info.size)
        if (!(await readFully(file, raw, firstBytes, 0))) return undefined
        const hash = createHash('sha256').update(raw.subarray(DIGEST_BYTES, firstBytes))
        if (firstBytes < info.size) {
          // Preserve the digest and all possible metadata while hashing the rest of the audio.
          const chunk = raw.subarray(HEADER_BYTES + MAX_METADATA_BYTES)
          for (let offset = firstBytes; offset < info.size;) {
            const length = Math.min(chunk.length, info.size - offset)
            if (!(await readFully(file, chunk, length, offset))) return undefined
            hash.update(chunk.subarray(0, length))
            offset += length
          }
        }
        if (!hash.digest().equals(raw.subarray(0, DIGEST_BYTES))) return undefined
        const metadataBytes = raw.readUInt32BE(DIGEST_BYTES)
        const start = HEADER_BYTES + metadataBytes
        if (!metadataBytes || metadataBytes > MAX_METADATA_BYTES || start >= info.size || info.size - start > this.maxAudioBytes) {
          return undefined
        }
        const meta = JSON.parse(raw.toString('utf8', HEADER_BYTES, start)) as {
          contentType?: unknown; modules?: unknown; associationsIncomplete?: unknown; voice?: unknown
        } | null
        if (!meta || typeof meta.contentType !== 'string' || !AUDIO_CONTENT_TYPE.test(meta.contentType)
          || !Array.isArray(meta.modules) || meta.modules.length > MAX_MODULES || !meta.modules.every(isTtsCacheModule)
          || typeof meta.associationsIncomplete !== 'boolean') {
          return undefined
        }
        if (this.maxTotalBytes !== undefined && signal && !signal.aborted) {
          await file.utimes(info.atimeMs / 1000, nextAccessTime()).catch(() => undefined)
        }
        const entry = {
          contentType: meta.contentType,
          associations: { modules: new Set(meta.modules), incomplete: meta.associationsIncomplete },
          voice: isVoiceLabel(meta.voice) ? meta.voice : undefined
        }
        return buffer ? entry : { ...entry, audio: raw.subarray(start) }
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
      associationsIncomplete: entry.associations.incomplete,
      voice: isVoiceLabel(entry.voice) ? entry.voice : undefined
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
