import { constants } from 'node:fs'
import { access, lstat, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { FastifyBaseLogger } from 'fastify'
import { TtsAudioCache } from './tts-cache.js'
import { MAX_TTS_AUDIO_BYTES } from './tts.js'

const MIB = 1024 * 1024
const DEFAULT_CONFIG = { enabled: true, maxBytes: 512 * MIB }

export interface TtsCacheConfig {
  enabled: boolean
  maxBytes: number
}

export function parseTtsCacheConfig(env: NodeJS.ProcessEnv): TtsCacheConfig {
  const { MACHAIRA_TTS_CACHE_ENABLED: enabled, MACHAIRA_TTS_CACHE_MAX_MIB: maxMiB } = env
  if (enabled !== undefined && enabled !== 'true' && enabled !== 'false') {
    throw new Error('MACHAIRA_TTS_CACHE_ENABLED must be true or false')
  }
  const maxBytes = maxMiB === undefined ? DEFAULT_CONFIG.maxBytes : Number(maxMiB) * MIB
  if ((maxMiB !== undefined && !/^\d+$/.test(maxMiB)) || !Number.isSafeInteger(maxBytes) || maxBytes < MIB) {
    throw new Error(`MACHAIRA_TTS_CACHE_MAX_MIB must be a whole number from 1 to ${Math.floor(Number.MAX_SAFE_INTEGER / MIB)}`)
  }
  return { enabled: enabled === undefined ? DEFAULT_CONFIG.enabled : enabled === 'true', maxBytes }
}

function cachePath(databasePath: string): string {
  return join(dirname(databasePath), 'tts-audio-cache')
}

export function createTtsCacheCleanup(databasePath: string): Pick<TtsAudioCache, 'removeModule'> | undefined {
  if (databasePath === ':memory:') return
  const directory = cachePath(databasePath)
  return {
    async removeModule(module: string) {
      const existing = await lstat(directory).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      })
      if (!existing) return
      if (!existing.isDirectory()) throw new Error('Cache path must be a directory')
      // Playback can be disabled while previous entries still need uninstall cleanup.
      await new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES).removeModule(module)
    }
  }
}

export function createTtsCacheMaintenance(databasePath: string): TtsAudioCache | undefined {
  if (databasePath === ':memory:') return
  // Saved audio remains available to maintenance when playback caching is off.
  return new TtsAudioCache(cachePath(databasePath), MAX_TTS_AUDIO_BYTES, { initialize: false })
}

export async function createTtsAudioCache(
  databasePath: string,
  log: Pick<FastifyBaseLogger, 'warn'>,
  { enabled, maxBytes }: TtsCacheConfig = DEFAULT_CONFIG
): Promise<TtsAudioCache | undefined> {
  if (databasePath === ':memory:') return

  const directory = cachePath(databasePath)
  if (!enabled) {
    try {
      await createTtsCacheMaintenance(databasePath)?.removeStaleStagingFiles()
    } catch (err) {
      log.warn({ err, directory }, 'Could not clean up TTS disk cache staging files')
    }
    return
  }

  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (!(await lstat(directory)).isDirectory()) throw new Error('Cache path must be a directory')
    await access(directory, constants.R_OK | constants.W_OK | constants.X_OK)
  } catch (err) {
    log.warn({ err, directory }, 'TTS disk cache unavailable')
    return
  }

  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: maxBytes })
  try {
    const space = await cache.checkDiskSpace()
    if (space?.lowSpace) {
      log.warn({ directory, maxBytes, availableBytes: space.availableBytes }, 'TTS disk cache cap exceeds available volume space')
    }
  } catch (err) {
    log.warn({ err, directory }, 'Could not check available space for the TTS disk cache')
  }

  return cache
}
