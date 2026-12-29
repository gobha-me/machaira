import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { openDatabase } from '../src/database.ts'
import { SharedSemanticCorpus } from '../src/semantic-corpus.ts'
import { corpusSourceIdentity, type IndexModule } from '../src/semantic-index-signatures.ts'

const publicText: IndexModule = {
  name: 'Public', kind: 'scripture', version: '1', locked: false, aiEligibility: 'public-domain'
}
const restricted = {
  ...publicText, name: 'Restricted', repository: 'first', distributionLicense: 'Restricted edition',
  aiEligibility: 'review-required' as const
}

function allow(module: IndexModule) {
  return { module: module.name, enabled: true, licenseAcknowledged: true, sourceIdentity: corpusSourceIdentity(module) }
}

function fixture(t: TestContext) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  db.exec(`
    INSERT INTO users (id,username,username_normalized,password_hash,role,created_at)
      VALUES ('member','member','member','unused','member',1);
    INSERT INTO corpus_module_preferences (user_id,module,ai_enabled,license_acknowledged_at,updated_at)
      VALUES ('member','Restricted',1,1,1);
  `)
  return { db, corpus: new SharedSemanticCorpus(db) }
}

test('only current deployment permission admits a licensed module and old member settings stay isolated', (t) => {
  const { db, corpus } = fixture(t)
  const installed = [restricted, publicText]
  assert.deepEqual(corpus.eligibleModules(installed), [publicText])
  assert.throws(() => corpus.setPreference({ module: 'Restricted', enabled: true }, installed), /Acknowledge/)
  assert.deepEqual(corpus.preferences(installed), {})
  assert.deepEqual(corpus.setPreference({ ...allow(restricted), module: ' Restricted ' }, installed), {
    module: 'Restricted', enabled: true
  })
  assert.deepEqual(corpus.eligibleModules(installed), [publicText, restricted])
  assert.deepEqual(db.prepare('SELECT ai_enabled FROM corpus_module_preferences WHERE user_id = ?').get('member'), { ai_enabled: 1 })

  const old = db.prepare('SELECT license_acknowledged_at FROM shared_corpus_module_preferences WHERE module = ?').get('Restricted')
  corpus.setPreference({ module: 'Restricted', enabled: false }, installed)
  assert.deepEqual(corpus.preferences(installed), { Restricted: false })
  assert.deepEqual(corpus.eligibleModules(installed), [publicText])
  assert.deepEqual(db.prepare('SELECT license_acknowledged_at FROM shared_corpus_module_preferences WHERE module = ?').get('Restricted'), old)
  assert.throws(() => corpus.setPreference({ module: 'Restricted', enabled: true }, installed), /Acknowledge/)
})

test('locked or unsupported catalog entries are excluded even with explicit consent', (t) => {
  const { corpus } = fixture(t)
  const locked = { ...restricted, name: 'Locked', locked: true }
  const dictionary = { ...restricted, name: 'Dictionary', kind: 'lexicon' as const }
  const general = { ...restricted, name: 'General', kind: 'general-book' as const }
  const installed = [locked, publicText, general, dictionary, restricted]
  for (const module of [locked, dictionary]) {
    assert.throws(() => corpus.setPreference({ module: module.name, enabled: true, licenseAcknowledged: true }, installed), /unavailable/)
  }
  corpus.setPreference(allow(general), installed)
  assert.deepEqual(corpus.eligibleModules(installed), [general, publicText])
  assert.throws(() => corpus.setPreference(null, installed), /preference is required/)
  assert.throws(() => corpus.setPreference({ module: 'Public', enabled: 'yes' }, installed), /boolean/)
  assert.throws(() => corpus.setPreference({ module: '   ', enabled: false }, installed), /Module is required/)
})

test('a same-name replacement from another repository needs its own license acknowledgement', (t) => {
  const { corpus } = fixture(t)
  const original = restricted
  const replacement = { ...original, repository: 'other' }
  corpus.setPreference(allow(original), [original])
  assert.deepEqual(corpus.eligibleModules([original]), [original])
  assert.deepEqual(corpus.eligibleModules([replacement]), [])
  assert.deepEqual(corpus.preferences([replacement]), { Restricted: false })
  assert.throws(() => corpus.setPreference(allow(original), [replacement]), /Refresh the Library/)
  assert.throws(() => corpus.setPreference({ module: replacement.name, enabled: true, licenseAcknowledged: true }, [replacement]), /Refresh the Library/)
  assert.deepEqual(corpus.eligibleModules([replacement]), [])
  corpus.setPreference(allow(replacement), [replacement])
  assert.deepEqual(corpus.eligibleModules([replacement]), [replacement])
  assert.deepEqual(corpus.eligibleModules([original]), [])
})

test('binds explicit consent for local modules with missing catalog fields', (t) => {
  const { corpus } = fixture(t)
  const local = {
    ...restricted, repository: undefined, distributionLicense: undefined, version: undefined
  }
  const request = allow(local)
  assert.deepEqual(corpus.eligibleModules([local]), [])
  corpus.setPreference(request, [local])
  assert.deepEqual(corpus.eligibleModules([local]), [local])
  assert.deepEqual(corpus.preferences([local]), { Restricted: true })
  assert.deepEqual(corpus.eligibleModules([{ ...local, repository: 'local' }]), [])
  assert.deepEqual(corpus.eligibleModules([{ ...local, distributionLicense: 'Specified later' }]), [])
  assert.deepEqual(corpus.eligibleModules([{ ...local, version: '1' }]), [])
  assert.deepEqual(corpus.eligibleModules([local, { ...local }]), [])
  corpus.invalidateModuleSource(local.name)
  assert.deepEqual(corpus.eligibleModules([local]), [], 'an identical-metadata re-import needs another acknowledgement')
  assert.throws(() => corpus.setPreference(request, [local]), /Refresh the Library/)
  const [reimported] = corpus.catalogForConsent([{ ...local, corpusSourceIdentity: corpusSourceIdentity(local) }])
  assert.notEqual(reimported.corpusSourceIdentity, request.sourceIdentity)
  corpus.setPreference({ ...request, sourceIdentity: reimported.corpusSourceIdentity }, [reimported])
  assert.deepEqual(corpus.eligibleModules([local]), [{ ...local, sourceEpoch: 1 }])
})

test('duplicate catalog entries cannot be enabled or inherit existing consent', (t) => {
  const { corpus } = fixture(t)
  const preference = allow(restricted)
  assert.throws(() => corpus.setPreference(preference, [restricted, { ...restricted, repository: 'other' }]), /ambiguous/)
  corpus.setPreference(preference, [restricted])
  assert.deepEqual(corpus.eligibleModules([restricted, restricted]), [])
})
