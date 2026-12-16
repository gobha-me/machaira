import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { parseSwordModuleConfig, SwordImportError } from '../src/sword-import.js'

const asv = readFileSync(new URL('./fixtures/sword-import/asv.conf', import.meta.url), 'utf8')
const dictionary = readFileSync(new URL('./fixtures/sword-import/2babdict.conf', import.meta.url), 'utf8')

function withPath(config: string, path: string): string {
  return config.replace(/^DataPath=.*$/m, () => `DataPath=${path}`)
}

describe('SWORD DataPath root and directory boundaries', () => {
  for (const path of [
    '././modules//texts/./ztext/asv///',
    'modules/texts/ztext/asv/./',
    './modules/texts//ztext/asv//'
  ]) {
    it(`normalizes the real ASV config path ${JSON.stringify(path)} to its archive directory`, () => {
      assert.deepEqual(parseSwordModuleConfig(withPath(asv, path)), {
        name: 'ASV', driver: 'zText', dataPath: 'modules/texts/ztext/asv'
      })
    })
  }

  for (const path of [
    'modules', './modules',
    'modules-backup/texts/ztext/asv',
    'modules2/texts/ztext/asv',
    'mods.d/modules/texts/ztext/asv',
    'modules/texts/ztext/asv\0/ot.bzz',
    'modules/texts/ztext/asv\\ot.bzz'
  ]) {
    it(`rejects a config path outside the precise modules/ boundary: ${JSON.stringify(path)}`, () => {
      assert.throws(() => parseSwordModuleConfig(withPath(asv, path)), SwordImportError)
    })
  }

  it('preserves literal dots in a filename stem without treating them as traversal segments', () => {
    assert.deepEqual(parseSwordModuleConfig(withPath(dictionary, './modules/lexdict/rawld/2babdict/v1..2')), {
      name: '2BabDict', driver: 'RawLD', dataPath: 'modules/lexdict/rawld/2babdict/v1..2'
    })
  })
})
