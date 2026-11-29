import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import NodeSwordInterface from 'node-sword-interface'

it('preserves Generic Book limit validation and native versification after a failed lookup', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'machaira-sword-patch-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const sword = new NodeSwordInterface(home)
  const missingBook = 'MissingGenericBook'

  for (const limit of [0, 100001]) {
    assert.throws(() => sword.getGenBookEntries(missingBook, limit),
      /Generic Book entry limit must be between 1 and 100000/, `limit ${limit}`)
  }
  for (const limit of [1, 100000]) {
    assert.throws(() => sword.getGenBookEntries(missingBook, limit), /MissingGenericBook/, `limit ${limit}`)
  }

  assert.equal(sword.mapVersificationReference('3John.1.15', 'KJV', 'OpenBible'), '')
  assert.equal(sword.mapVersificationReference('3John.1.14', 'KJV', 'OpenBible'), '3John.1.14-3John.1.15')
})
