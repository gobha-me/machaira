import { createWriteStream } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { dirname, join, posix, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import yauzl, { type Entry, type ZipFile } from 'yauzl'
import { SWORD_DATA_DIR, listCatalog, refreshLocalModules } from './sword.js'

const MAX_FILES = 5_000
const MAX_EXPANDED_BYTES = 64 * 1024 * 1024
const MODULE_DRIVERS = new Set([
  'zText', 'RawText', 'RawText4', 'zCom', 'RawCom', 'RawCom4',
  'zLD', 'RawLD', 'RawLD4', 'RawGenBook'
])

export class SwordImportError extends Error {}

export function validateSwordArchivePath(value: string): string {
  if (!value || value.includes('\\') || value.includes('\0') || posix.isAbsolute(value)) {
    throw new SwordImportError('Archive contains an unsafe path')
  }
  const clean = posix.normalize(value).replace(/^\.\//, '')
  if (clean === '..' || clean.startsWith('../') || !['mods.d/', 'modules/'].some((root) => clean.startsWith(root))) {
    throw new SwordImportError('Archive must contain only mods.d/ and modules/ SWORD files')
  }
  return clean
}

function isSymlink(entry: Entry): boolean {
  return ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000
}

function zipReadError(error: unknown): Error {
  if (error instanceof Error && 'syscall' in error) return error
  return new SwordImportError('Archive is not a valid ZIP file', { cause: error })
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolveZip, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) {
        // ZIP parsing failures describe the upload; filesystem errors still
        // describe a server failure and must keep their original status.
        reject(zipReadError(error))
        return
      }
      resolveZip(zip)
    })
  })
}

function entryStream(zip: ZipFile, entry: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolveStream, reject) => {
    zip.openReadStream(entry, (error, stream) => error || !stream ? reject(zipReadError(error)) : resolveStream(stream))
  })
}

async function extractValidated(zipPath: string, staging: string): Promise<string[]> {
  const zip = await openZip(zipPath)
  const files: string[] = []
  const paths = new Set<string>()
  let entryCount = 0
  let expanded = 0
  try {
    await new Promise<void>((resolveEntries, reject) => {
      zip.once('error', (error) => reject(zipReadError(error)))
      zip.once('end', resolveEntries)
      zip.on('entry', (entry) => {
        void (async () => {
          const relative = validateSwordArchivePath(entry.fileName)
          if (isSymlink(entry)) throw new SwordImportError('Symbolic links are not allowed in imports')
          entryCount += 1
          expanded += entry.uncompressedSize
          if (expanded > MAX_EXPANDED_BYTES || entryCount > MAX_FILES) {
            throw new SwordImportError('Archive exceeds the expanded size or file-count limit')
          }
          if (paths.has(relative)) throw new SwordImportError(`Archive repeats path ${relative}`)
          paths.add(relative)
          const target = resolve(staging, ...relative.split('/'))
          if (!target.startsWith(`${resolve(staging)}${sep}`)) throw new SwordImportError('Archive path escapes staging')
          if (relative.endsWith('/')) {
            await mkdir(target, { recursive: true })
          } else {
            await mkdir(dirname(target), { recursive: true })
            const stream = await entryStream(zip, entry)
            await pipeline(stream, createWriteStream(target, { flags: 'wx' }))
            files.push(relative)
          }
          zip.readEntry()
        })().catch(reject)
      })
      zip.readEntry()
    })
  } finally {
    zip.close()
  }
  return files
}

export function validSwordModuleName(name: unknown): name is string {
  return typeof name === 'string' && name !== '.' && name !== '..' && /^[A-Za-z0-9_.-]{1,80}$/.test(name)
}

export function parseSwordModuleConfig(text: string): { name: string; driver: string; dataPath: string; blockType?: string } {
  const sections = [...text.matchAll(/^\s*\[([^\]]+)]\s*$/gm)]
  if (sections.length !== 1) throw new SwordImportError('Each module configuration must contain exactly one module')
  const section = sections[0][1].trim()
  const driver = text.match(/^\s*ModDrv\s*=\s*(.+?)\s*$/mi)?.[1]?.trim()
  const dataPath = text.match(/^\s*DataPath\s*=\s*(.+?)\s*$/mi)?.[1]?.trim()
  if (!validSwordModuleName(section)) throw new SwordImportError('Module configuration has an invalid name')
  if (!driver || !MODULE_DRIVERS.has(driver)) throw new SwordImportError('Module uses an unsupported SWORD driver')
  // Validate before normalizing so an interior traversal cannot disappear. Keep
  // the same POSIX path semantics as ZIP entries, independent of the host OS.
  if (!dataPath || dataPath.includes('\\') || dataPath.includes('\0')
    || posix.isAbsolute(dataPath) || dataPath.split('/').includes('..')) {
    throw new SwordImportError('Module configuration has an unsafe DataPath')
  }
  if (['RawLD', 'RawLD4', 'zLD', 'RawGenBook'].includes(driver) && dataPath.endsWith('/')) {
    throw new SwordImportError('Module configuration has an unsafe DataPath')
  }
  const clean = posix.normalize(dataPath).replace(/\/+$/, '')
  if (!clean.startsWith('modules/')) throw new SwordImportError('Module configuration has an unsafe DataPath')
  if (driver === 'zText' || driver === 'zCom') {
    const block = text.match(/^\s*BlockType\s*=\s*(.+?)\s*$/mi)?.[1]?.trim().toUpperCase()
    const blockType = block === 'BOOK' ? 'b' : block === 'VERSE' ? 'v' : 'c'
    return { name: section, driver, dataPath: clean, blockType }
  }
  return { name: section, driver, dataPath: clean }
}

export function validateSwordModuleFiles(config: ReturnType<typeof parseSwordModuleConfig>, files: string[]): void {
  // RawLD/zLD and tree-key books configure a filename stem, while verse-based
  // modules configure a directory. Match only native data suffixes for stems.
  const suffixes: Record<string, string[]> = {
    RawLD: ['.dat', '.idx'],
    RawLD4: ['.dat', '.idx'],
    zLD: ['.dat', '.idx', '.zdt', '.zdx'],
    RawGenBook: ['.dat', '.idx', '.bdt']
  }
  const dataPrefix = config.dataPath
  const paths = new Set(files)
  const stemSuffixes = suffixes[config.driver]
  const hasData = stemSuffixes
    ? stemSuffixes.every((suffix) => paths.has(`${dataPrefix}${suffix}`))
    : ['ot', 'nt'].some((testament) => {
      if (config.driver === 'zText' || config.driver === 'zCom') {
        return ['zs', 'zv', 'zz'].every((suffix) =>
          paths.has(`${dataPrefix}/${testament}.${config.blockType ?? 'c'}${suffix}`))
      }
      return paths.has(`${dataPrefix}/${testament}`) && paths.has(`${dataPrefix}/${testament}.vss`)
    })
  if (!hasData) {
    throw new SwordImportError(`Module ${config.name} is missing its configured data files`)
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false)
}

export async function importSwordZip(zipPath: string): Promise<{ modules: string[] }> {
  const staging = await mkdtemp(join(tmpdir(), 'machaira-sword-import-'))
  const copied: string[] = []
  try {
    const files = await extractValidated(zipPath, staging)
    const confs = files.filter((file) => file.startsWith('mods.d/') && file.endsWith('.conf'))
    if (confs.length === 0) throw new SwordImportError('Archive contains no SWORD module configuration')
    const configs = await Promise.all(confs.map(async (file) => ({ file, ...parseSwordModuleConfig(await readFile(join(staging, file), 'utf8')) })))
    const knownNames = new Set((await listCatalog()).map((module) => module.name.toLocaleLowerCase()))
    for (const config of configs) {
      if (knownNames.has(config.name.toLocaleLowerCase())) throw new SwordImportError(`Module name ${config.name} already exists in the catalog`)
      knownNames.add(config.name.toLocaleLowerCase())
      validateSwordModuleFiles(config, files)
    }
    for (const relative of files.filter((file) => !file.startsWith('mods.d/'))) {
      const destination = join(SWORD_DATA_DIR, relative)
      if (await exists(destination)) throw new SwordImportError(`Import collides with existing file ${relative}`)
      await mkdir(dirname(destination), { recursive: true })
      await copyFile(join(staging, relative), destination)
      copied.push(destination)
    }
    for (const config of configs) {
      const destination = join(SWORD_DATA_DIR, config.file)
      if (await exists(destination)) throw new SwordImportError(`Import collides with existing file ${config.file}`)
      await mkdir(dirname(destination), { recursive: true })
      await copyFile(join(staging, config.file), destination)
      copied.push(destination)
    }
    await refreshLocalModules()
    return { modules: configs.map((config) => config.name) }
  } catch (error) {
    await Promise.all(copied.reverse().map((path) => rm(path, { force: true })))
    throw error
  } finally {
    await rm(staging, { recursive: true, force: true })
    await rm(zipPath, { force: true })
  }
}
