import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { TestContext } from 'node:test'

// John 1:1 from the ASV 1.3 (public domain) and OEB 1.1 (CC0) SWORD modules.
// https://github.com/tholum/webbible/tree/9622d326c906f7053b8f2f19dfe0321343a53f65/library/modules/texts/ztext
const excerpts = [
  {
    edition: 'ASV',
    license: 'Public Domain',
    content: 'In the beginning was the Word, and the Word was with God, and the Word was God.'
  },
  {
    edition: 'OEB',
    license: 'Creative Commons: CC0',
    content: 'In the beginning the Word was; and the Word was with God; and the Word was God.'
  }
]

// RawText uses a four-byte offset and two-byte length per verse key, including
// heading keys. Pad both KJV versification indexes so all other entries are empty.
const recordSize = 6
const oldTestamentRecords = 24_115
const newTestamentRecords = 8_246
const johnOneOneRecord = 2_975

export async function installStudySwordFixtures(t: TestContext, sword: typeof import('../../src/sword.ts')) {
  const { refreshLocalModules, SWORD_DATA_DIR } = sword
  const modsDir = join(SWORD_DATA_DIR, 'mods.d')
  await mkdir(modsDir, { recursive: true })
  const dataDir = await mkdtemp(join(SWORD_DATA_DIR, 'machaira-study-'))
  const configs: string[] = []
  t.after(async () => {
    await Promise.all(configs.map((path) => rm(path, { force: true })))
    await rm(dataDir, { recursive: true, force: true })
  })

  const fixtures = excerpts.map(({ edition, ...excerpt }) => ({
    module: `${basename(dataDir)}-${edition}`,
    ...excerpt
  }))
  for (const { module, license, content } of fixtures) {
    const moduleDir = join(dataDir, module)
    await mkdir(moduleDir)
    const text = Buffer.from(content)
    const newTestament = Buffer.alloc(newTestamentRecords * recordSize)
    newTestament.writeUInt16LE(text.length, johnOneOneRecord * recordSize + 4)
    await Promise.all([
      writeFile(join(moduleDir, 'ot'), ''),
      writeFile(join(moduleDir, 'ot.vss'), Buffer.alloc(oldTestamentRecords * recordSize)),
      writeFile(join(moduleDir, 'nt'), text),
      writeFile(join(moduleDir, 'nt.vss'), newTestament)
    ])
    const configPath = join(modsDir, `${module}.conf`)
    await writeFile(configPath, [
      `[${module}]`,
      `DataPath=./${basename(dataDir)}/${module}/`,
      'ModDrv=RawText',
      'Versification=KJV',
      'Encoding=UTF-8',
      'Lang=en',
      `DistributionLicense=${license}`,
      ''
    ].join('\n'), { flag: 'wx' })
    configs.push(configPath)
  }
  await refreshLocalModules()
  return fixtures
}
