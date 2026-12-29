import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

const DIGEST_BYTES = 32
const HEADER_BYTES = DIGEST_BYTES + 4
const MAX_METADATA_BYTES = 256 * 1024
const MAX_MODULES = 256
const CACHE_KEY = /^[A-Za-z0-9_-]{43}$/
const AUDIO_CONTENT_TYPE = /^audio\/[a-z0-9!#$&^_.+-]+$/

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

interface Flight {
  controller: AbortController
  associations: Associations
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

// One instance per service. The supplied directory belongs to the app data
// volume. Callers must resolve and authorize the effective provider first.
export class TtsAudioCache {
  private readonly flights = new Map<string, Flight>()

  constructor(
    private readonly directory: string,
    private readonly maxAudioBytes: number
  ) {}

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
        controller, associations: { modules: new Set(), incomplete: false },
        subscribers: 0, persisting: false,
        result: Promise.resolve().then(() => this.loadOrGenerate(key, started, generate))
      }
      this.flights.set(key, started)
      flight = started
    }
    associate(flight.associations, module)
    return this.subscribe(key, flight, signal)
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
      const stored = await this.read(key)
      signal.throwIfAborted()
      const { audio, contentType } = stored ?? await generate(signal)
      signal.throwIfAborted()
      flight.persisting = true
      const associations = stored?.associations ?? { modules: new Set<string>(), incomplete: false }
      let needsWrite = !stored
      for (;;) {
        const members = associations.modules.size
        const incomplete = associations.incomplete
        associations.incomplete ||= flight.associations.incomplete
        for (const module of flight.associations.modules) associate(associations, module)
        if (!needsWrite && associations.modules.size === members && associations.incomplete === incomplete) break
        needsWrite = false
        if (await this.write(key, { audio, contentType, associations })) continue
        if (!stored) break
        // The old entry cannot account for this playback without the rewrite.
        // Regenerate outside the persistence phase so subscribers can cancel.
        flight.persisting = false
        if (!flight.subscribers) flight.controller.abort()
        signal.throwIfAborted()
        return await generate(signal)
      }
      return { audio, contentType }
    } finally {
      if (this.flights.get(key) === flight) this.flights.delete(key)
    }
  }

  private async read(key: string): Promise<StoredAudio | undefined> {
    try {
      const file = await open(join(this.directory, key), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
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
        return {
          contentType: meta.contentType, audio: raw.subarray(start),
          associations: { modules: new Set(meta.modules), incomplete: meta.associationsIncomplete }
        }
      } finally {
        await file.close()
      }
    } catch {
      return undefined
    }
  }

  private async write(key: string, entry: StoredAudio): Promise<boolean> {
    if (!entry.audio.length || entry.audio.length > this.maxAudioBytes || !AUDIO_CONTENT_TYPE.test(entry.contentType)) {
      return false
    }
    const metadata = Buffer.from(JSON.stringify({
      contentType: entry.contentType, modules: [...entry.associations.modules].sort(),
      associationsIncomplete: entry.associations.incomplete
    }))
    if (metadata.length > MAX_METADATA_BYTES) return false
    const header = Buffer.alloc(HEADER_BYTES)
    header.writeUInt32BE(metadata.length, DIGEST_BYTES)
    const digest = createHash('sha256')
      .update(header.subarray(DIGEST_BYTES)).update(metadata).update(entry.audio).digest()
    digest.copy(header)
    const stage = join(this.directory, '.' + randomUUID())
    let staged = false
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const file = await open(stage, 'wx', 0o600)
      staged = true
      try {
        await file.writeFile(Buffer.concat([header, metadata, entry.audio]))
        await file.sync()
      } finally {
        await file.close()
      }
      await rename(stage, join(this.directory, key))
      staged = false
      return true
    } catch {
      return false
    } finally {
      if (staged) await rm(stage, { force: true }).catch(() => undefined)
    }
  }
}
