import { createHash } from 'node:crypto'
import type { RepoModuleInfo } from './sword.js'

export const MAX_DIMENSION = 8192
export type IndexProvider = { kind: string; baseUrl: string; model: string }
export type IndexModule = Pick<RepoModuleInfo,
  'name' | 'version' | 'kind' | 'locked' | 'aiEligibility' | 'repository' | 'distributionLicense'> & { sourceEpoch?: number }

export function corpusSourceIdentity(module: IndexModule): string {
  return JSON.stringify([
    module.repository?.trim() || null,
    module.name,
    module.version?.trim() || null,
    module.kind,
    module.distributionLicense?.trim() || null
  ])
}

function signature(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function providerSignature({ kind, baseUrl, model }: IndexProvider): string {
  return signature({ kind, baseUrl, model })
}

export function moduleSignature(modules: readonly Pick<RepoModuleInfo, 'name' | 'version' | 'kind'>[]): string {
  return signature([...modules].sort((left, right) => left.name.localeCompare(right.name)).map((module) => ({
    name: module.name,
    version: module.version ?? null,
    kind: module.kind
  })))
}

export function sharedModuleSignature(modules: readonly IndexModule[]): string {
  return signature([...modules].sort((left, right) => left.name.localeCompare(right.name)).map((module) => ({
    name: module.name,
    version: module.version ?? null,
    kind: module.kind,
    repository: module.repository?.trim() ?? null,
    license: module.distributionLicense?.trim() ?? null,
    eligibility: module.aiEligibility,
    ...(module.sourceEpoch ? { sourceEpoch: module.sourceEpoch } : {})
  })))
}
