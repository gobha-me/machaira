import assert from 'node:assert/strict'
import { test } from 'node:test'
import NodeSwordInterface from 'node-sword-interface'
import { corpusSourceIdentity } from '../src/semantic-index-signatures.ts'
import { installModule, isInstalledBible, listCatalog, listInstalledModules, uninstallModule } from '../src/sword.ts'

test('Library consent uses installed metadata when the repository lists a newer or same-name edition', async t => {
  t.mock.method(NodeSwordInterface.prototype, 'getAllLocalModules', (type: string) => type === 'BIBLE' ? [
    { name: 'Edition', repository: 'CrossWire', version: '1', distributionLicense: 'Installed license' },
    { name: 'Local', version: '1' }
  ] : [])
  t.mock.method(NodeSwordInterface.prototype, 'getRepoNames', () => ['CrossWire'])
  t.mock.method(NodeSwordInterface.prototype, 'getAllRepoModules', (_repo: string, type: string) => type === 'BIBLE' ? [
    { name: 'Edition', version: '2', distributionLicense: 'Newer license' },
    { name: 'Local', version: '1', distributionLicense: 'Remote license' }
  ] : [])
  t.mock.method(NodeSwordInterface.prototype, 'getBookList', () => [])

  const catalog = await listCatalog()
  const installed = await listInstalledModules()
  const localEdition = catalog.find(module => module.id === 'CrossWire:Edition')!
  assert.equal(localEdition.version, '1')
  assert.equal(localEdition.distributionLicense, 'Installed license')
  assert.equal(localEdition.corpusSourceIdentity, corpusSourceIdentity(installed.find(module => module.name === 'Edition')!))

  const localImport = catalog.find(module => module.id === 'local:Local')!
  assert.equal(localImport.installed, true)
  assert.equal(localImport.distributionLicense, undefined)
  assert.equal(localImport.corpusSourceIdentity, corpusSourceIdentity(installed.find(module => module.name === 'Local')!))
  const remoteMatch = catalog.find(module => module.id === 'CrossWire:Local')!
  assert.equal(remoteMatch.installed, false)
  assert.equal(remoteMatch.corpusSourceIdentity, undefined)
})

test('checks the exact installed Bible through the serialized local lookup', async t => {
  const edition = { name: 'Edition', type: 'Biblical Texts' }
  let installed = true
  const list = t.mock.method(NodeSwordInterface.prototype, 'getAllLocalModules', (type: string) =>
    installed && type === 'BIBLE' ? [edition] : [])
  t.mock.method(NodeSwordInterface.prototype, 'getLocalModule', (name: string) => {
    if (name === 'Dictionary') return { name, type: 'Lexicons / Dictionaries' }
    return installed && name.toLowerCase() === 'edition' ? edition : undefined
  })
  t.mock.method(NodeSwordInterface.prototype, 'uninstallModule', async () => {
    await Promise.resolve()
    installed = false
  })
  t.mock.method(NodeSwordInterface.prototype, 'refreshLocalModules', () => {})

  assert.equal(await isInstalledBible('Edition'), true)
  assert.equal(await isInstalledBible('edition'), false)
  assert.equal(await isInstalledBible('Dictionary'), false)
  assert.equal(await isInstalledBible('Absent'), false)
  assert.equal(list.mock.callCount(), 0)

  const removal = uninstallModule('Edition')
  assert.equal(await isInstalledBible('Edition'), false)
  assert.equal(await removal, true)
})

test('replacement and removal invalidate the installed source before native mutation', async t => {
  const sequence: string[] = []
  let installed = true
  t.mock.method(NodeSwordInterface.prototype, 'getAllLocalModules', (type: string) => installed && type === 'BIBLE'
    ? [{ name: 'Edition', repository: 'CrossWire', version: '1' }] : [])
  t.mock.method(NodeSwordInterface.prototype, 'getRepoNames', () => ['CrossWire'])
  t.mock.method(NodeSwordInterface.prototype, 'isModuleAvailableInRepo', () => true)
  t.mock.method(NodeSwordInterface.prototype, 'installModule', async () => { installed = true; sequence.push('installed') })
  t.mock.method(NodeSwordInterface.prototype, 'uninstallModule', async () => { installed = false; sequence.push('removed') })
  t.mock.method(NodeSwordInterface.prototype, 'refreshLocalModules', () => { sequence.push('refreshed') })

  await installModule('CrossWire', 'Edition', () => {}, () => sequence.push('replacement invalidated'))
  await uninstallModule('Edition', () => sequence.push('removal invalidated'))
  await installModule('CrossWire', 'Edition', () => {}, () => sequence.push('unexpected invalidation'))
  assert.deepEqual(sequence, [
    'replacement invalidated', 'installed', 'refreshed',
    'removal invalidated', 'removed', 'refreshed',
    'installed', 'refreshed'
  ])
})

test('failed invalidation prevents replacing or removing the installed source', async t => {
  const edition = { name: 'Edition', repository: 'CrossWire', version: '1' }
  t.mock.method(NodeSwordInterface.prototype, 'getAllLocalModules', (type: string) => type === 'BIBLE' ? [edition] : [])
  t.mock.method(NodeSwordInterface.prototype, 'getRepoNames', () => ['CrossWire'])
  t.mock.method(NodeSwordInterface.prototype, 'isModuleAvailableInRepo', () => true)
  const install = t.mock.method(NodeSwordInterface.prototype, 'installModule', async () => {})
  const uninstall = t.mock.method(NodeSwordInterface.prototype, 'uninstallModule', async () => {})
  const invalidate = () => { throw new Error('fixture storage failure') }

  await assert.rejects(installModule('CrossWire', 'Edition', () => {}, invalidate), /fixture storage failure/)
  await assert.rejects(uninstallModule('Edition', invalidate), /fixture storage failure/)
  assert.equal(install.mock.callCount(), 0)
  assert.equal(uninstall.mock.callCount(), 0)
})
