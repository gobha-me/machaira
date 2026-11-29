import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { it } from 'node:test'

const dependency = 'node-sword-interface'

interface WorkspacePackage {
  dependencies?: Record<string, string>
}

const lockfile = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')) as {
  packages: Record<string, WorkspacePackage & { version?: string }>
}

it('keeps the server on the SWORD release with the previous HTTP transport', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as WorkspacePackage
  const version = '1.0.124'
  assert.equal(manifest.dependencies?.[dependency], version, 'the server manifest must use an exact pin')
  assert.equal(lockfile.packages.server?.dependencies?.[dependency], version, 'the lockfile must record the exact pin')

  const resolved = lockfile.packages[`server/node_modules/${dependency}`] ?? lockfile.packages[`node_modules/${dependency}`]
  assert.equal(resolved?.version, version, 'the server must resolve the pinned release')
})

it('ships the native SWORD patch for the version selected by npm ci', () => {
  const version = lockfile.packages[`node_modules/${dependency}`]?.version
  assert.ok(version, 'node-sword-interface must be present in the lockfile')

  const patches = readdirSync(new URL('../../patches/', import.meta.url))
    .filter((name) => name.startsWith(`${dependency}+`) && name.endsWith('.patch'))
  assert.deepEqual(patches, [`${dependency}+${version}.patch`])
})
