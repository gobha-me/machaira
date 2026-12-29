import assert from 'node:assert/strict'
import { test } from 'node:test'
import NodeSwordInterface from 'node-sword-interface'
import { corpusSourceIdentity } from '../src/semantic-index-signatures.ts'
import { installModule, listCatalog, listInstalledModules, uninstallModule } from '../src/sword.ts'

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

test('successful replacement and removal invalidate the installed source before another catalogue read', async t => {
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
    'installed', 'refreshed', 'replacement invalidated',
    'removed', 'refreshed', 'removal invalidated',
    'installed', 'refreshed'
  ])
})
