import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { it } from 'node:test'

it('ships the native SWORD patch for the version selected by npm ci', () => {
  const lockfile = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')) as {
    packages: Record<string, { version?: string }>
  }
  const version = lockfile.packages['node_modules/node-sword-interface']?.version
  assert.ok(version, 'node-sword-interface must be present in the lockfile')

  const patches = readdirSync(new URL('../../patches/', import.meta.url))
    .filter((name) => name.startsWith('node-sword-interface+') && name.endsWith('.patch'))
  assert.deepEqual(patches, [`node-sword-interface+${version}.patch`])
})
