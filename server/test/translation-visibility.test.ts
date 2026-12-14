import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { openDatabase, type MachairaDatabase } from '../src/database.ts'
import type { RepoModuleInfo } from '../src/sword.ts'
import { TranslationVisibilityService } from '../src/translation-visibility.ts'

const alice = { id: 'alice', role: 'member' } as const
const bob = { id: 'bob', role: 'member' } as const
const admin = { id: 'admin', role: 'admin' } as const

const web: RepoModuleInfo = {
  id: 'WEB', name: 'WEB', type: 'BIBLE', description: 'World English Bible', language: 'en',
  hasStrongs: false, hasGreekStrongsKeys: false, hasHebrewStrongsKeys: false,
  hasFootnotes: false, hasHeadings: false, hasRedLetterWords: false,
  hasCrossReferences: false, locked: false, installed: true,
  kind: 'scripture', collection: 'bible', coverage: [], coverageSource: 'unknown',
  format: 'standalone', coverageSummary: '', aiEligibility: 'public-domain'
}
const asv = { ...web, id: 'ASV', name: 'ASV', description: 'American Standard Version' }

describe('TranslationVisibilityService', () => {
  let db: MachairaDatabase
  let service: TranslationVisibilityService

  beforeEach(() => {
    db = openDatabase(':memory:')
    const insert = db.prepare(`
      INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
      VALUES (?, ?, ?, 'unused', ?, 1)
    `)
    for (const { id, role } of [alice, bob, admin]) insert.run(id, id, id, role)
    service = new TranslationVisibilityService(db)
  })

  afterEach(() => { db.close() })

  it('hides and restores a translation idempotently for one member only', () => {
    const modules = [web, asv]
    const visible = modules.map(module => ({ ...module, visible: true }))
    assert.deepEqual(service.describe(modules, alice), visible)
    for (const value of [false, false, true, true]) {
      service.setVisible(alice.id, web.name, value)
      assert.deepEqual(service.describe(modules, alice), [
        { ...web, visible: value }, { ...asv, visible: true }
      ])
      assert.deepEqual(service.describe(modules, bob), visible)
    }
  })

  it('pins and unpins idempotently without changing account visibility', () => {
    for (const pinned of [true, true, false, false]) {
      service.setPinned(web.name, pinned)
      assert.deepEqual(service.describe([web], admin)[0].references, {
        visibleAccounts: 3, memberPins: 0, adminPinned: pinned, total: pinned ? 4 : 3
      })
    }
  })

  it('leaves non-scripture and uninstalled modules unchanged for both roles', () => {
    const modules: RepoModuleInfo[] = [
      { ...web, kind: 'commentary', type: 'COMMENTARY', collection: 'reference' },
      { ...asv, installed: false }
    ]
    const expected = structuredClone(modules)
    for (const user of [alice, admin]) {
      assert.deepEqual(service.describe(modules, user), expected)
    }
  })

  it('reports per-translation counts separately from the admin visibility', () => {
    service.setVisible(alice.id, web.name, false)
    service.setVisible(bob.id, asv.name, false)
    service.setVisible(admin.id, asv.name, false)
    service.setPinned(web.name, true)
    const save = db.prepare('INSERT INTO user_preferences (user_id, preferences_json, updated_at) VALUES (?, ?, 1)')
    save.run(alice.id, JSON.stringify({ defaultModuleName: 'WEB', compareModuleNames: ['WEB', 'ASV'] }))
    save.run(bob.id, JSON.stringify({ defaultModuleName: 'ASV', compareModuleNames: null }))

    assert.deepEqual(service.describe([web, asv], admin), [
      { ...web, visible: true, references: { visibleAccounts: 2, memberPins: 1, adminPinned: true, total: 4 } },
      { ...asv, visible: false, references: { visibleAccounts: 1, memberPins: 2, adminPinned: false, total: 3 } }
    ])
  })

  it('ignores malformed preferences and still counts pins from other accounts', () => {
    db.prepare('INSERT INTO user_preferences (user_id, preferences_json, updated_at) VALUES (?, ?, 1), (?, ?, 1)')
      .run(alice.id, '{', bob.id, JSON.stringify({ compareModuleNames: ['WEB'] }))
    assert.equal(service.describe([web], admin)[0].references?.memberPins, 1)
  })

  it('retains only explicit pins when every account hides a translation', () => {
    for (const user of [alice, bob, admin]) service.setVisible(user.id, web.name, false)
    const save = db.prepare('INSERT INTO user_preferences (user_id, preferences_json, updated_at) VALUES (?, ?, 1)')
    save.run(alice.id, JSON.stringify({ defaultModuleName: 'WEB', compareModuleNames: ['WEB'] }))
    save.run(bob.id, JSON.stringify({ defaultModuleName: 'WEB', compareModuleNames: null }))
    service.setPinned(web.name, true)

    assert.deepEqual(service.describe([web], alice), [{ ...web, visible: false }])
    assert.deepEqual(service.describe([web], admin), [
      { ...web, visible: false, references: { visibleAccounts: 0, memberPins: 2, adminPinned: true, total: 3 } }
    ])
  })
})
