import type { MachairaDatabase } from './database.js'
import { SemanticInputError } from './semantic-errors.js'
import { corpusSourceIdentity, type IndexModule } from './semantic-index-signatures.js'

export function parseCorpusPreference(input: unknown): { module: string; enabled: boolean; sourceIdentity?: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SemanticInputError('Corpus preference is required')
  const body = input as Record<string, unknown>
  if (typeof body.module !== 'string' || !body.module.trim()) throw new SemanticInputError('Module is required')
  const module = body.module.trim()
  if (module.length > 200) throw new SemanticInputError('Module is too long')
  if (typeof body.enabled !== 'boolean') throw new SemanticInputError('enabled must be a boolean')
  if (body.enabled && body.licenseAcknowledged !== true) {
    throw new SemanticInputError('Acknowledge the module license before enabling AI processing')
  }
  const sourceIdentity = typeof body.sourceIdentity === 'string' ? body.sourceIdentity : undefined
  return { module, enabled: body.enabled, sourceIdentity }
}

interface SharedPreference {
  module: string
  enabled: number
  source_identity: string | null
  source_epoch: number
}

function uniqueInstalledModules<T extends IndexModule>(installed: readonly T[]): Map<string, T | null> {
  const modules = new Map<string, T | null>()
  for (const module of installed) {
    modules.set(module.name, modules.has(module.name) ? null : module)
  }
  return modules
}

function supportsIndex(module: IndexModule): boolean {
  return !module.locked && (module.kind === 'scripture' || module.kind === 'general-book')
}

function acknowledged(module: IndexModule, preference: SharedPreference | undefined): boolean {
  if (preference?.enabled !== 1) return false
  if (module.aiEligibility === 'public-domain') return true
  return corpusSourceIdentity(module) === preference.source_identity
}

function confirmation(identity: string, epoch: number): string {
  return epoch === 0 ? identity : JSON.stringify([identity, epoch])
}

interface LegacyCorpusAcknowledgement {
  module: string
  license_acknowledged_at: number
  updated_at: number
}

export function legacyCorpusAcknowledgements(db: MachairaDatabase, owner: string | null): LegacyCorpusAcknowledgement[] {
  return db.prepare(`
    SELECT module, license_acknowledged_at, updated_at
    FROM corpus_module_preferences
    WHERE user_id = ? AND ai_enabled = 1 AND license_acknowledged_at IS NOT NULL
  `).all(owner) as LegacyCorpusAcknowledgement[]
}

/** Deployment corpus preferences. Callers authorize writes with the administrator route. */
export class SharedSemanticCorpus {
  constructor(private readonly db: MachairaDatabase) {}

  carryOver(acknowledgements: readonly LegacyCorpusAcknowledgement[], installed: readonly IndexModule[]): void {
    const catalog = uniqueInstalledModules(installed)
    const insert = this.db.prepare(`
      INSERT INTO shared_corpus_module_preferences (module, ai_enabled, license_acknowledged_at, source_identity, updated_at)
      VALUES (?, 1, ?, ?, ?)
    `)
    for (const acknowledgement of acknowledgements) {
      const module = catalog.get(acknowledgement.module)
      if (module && supportsIndex(module)) {
        insert.run(module.name, acknowledgement.license_acknowledged_at, corpusSourceIdentity(module), acknowledgement.updated_at)
      }
    }
  }

  private preferenceRows(): SharedPreference[] {
    return this.db.prepare(`
      SELECT module, ai_enabled AND license_acknowledged_at IS NOT NULL AS enabled, source_identity, source_epoch
      FROM shared_corpus_module_preferences
    `).all() as SharedPreference[]
  }

  preferences(installed: readonly IndexModule[]): Record<string, boolean> {
    const catalog = uniqueInstalledModules(installed)
    return Object.fromEntries(this.preferenceRows().map(preference => {
      const module = catalog.get(preference.module)
      return [preference.module, Boolean(module && supportsIndex(module) && acknowledged(module, preference))]
    }))
  }

  catalogForConsent<T extends IndexModule & { corpusSourceIdentity?: string }>(installed: readonly T[]): T[] {
    const rows = this.db.prepare(`
      SELECT module, source_epoch FROM shared_corpus_module_preferences WHERE source_epoch > 0
    `).all() as { module: string; source_epoch: number }[]
    const epochs = new Map(rows.map(row => [row.module, row.source_epoch]))
    return installed.map(module => {
      const epoch = epochs.get(module.name)
      return epoch && module.corpusSourceIdentity
        ? { ...module, corpusSourceIdentity: confirmation(module.corpusSourceIdentity, epoch) }
        : module
    })
  }

  invalidateModuleSource(module: string): void {
    // Retain historical acknowledgement and invalidate any drawer opened
    // before changing the source, even when the next install has the same metadata.
    this.db.prepare(`
      INSERT INTO shared_corpus_module_preferences (module, ai_enabled, source_epoch, updated_at)
      VALUES (?, 0, 1, ?)
      ON CONFLICT(module) DO UPDATE SET
        ai_enabled = 0, source_epoch = source_epoch + 1, updated_at = excluded.updated_at
    `).run(module, Date.now())
  }

  setPreference(input: unknown, installed: readonly IndexModule[]): { module: string; enabled: boolean } {
    const { module: name, enabled, sourceIdentity } = parseCorpusPreference(input)
    let identity: string | null = null
    if (enabled) {
      const module = uniqueInstalledModules(installed).get(name)
      if (!module || !supportsIndex(module)) {
        throw new SemanticInputError('The installed module is unavailable or ambiguous')
      }
      identity = corpusSourceIdentity(module)
      const record = this.db.prepare(`
        SELECT source_epoch FROM shared_corpus_module_preferences WHERE module = ?
      `).get(name) as { source_epoch: number } | undefined
      if (sourceIdentity !== confirmation(identity, record?.source_epoch ?? 0)) {
        throw new SemanticInputError('Refresh the Library and review the license for this installed edition again')
      }
    }
    const now = Date.now()
    this.db.prepare(`
      INSERT INTO shared_corpus_module_preferences (module, ai_enabled, license_acknowledged_at, source_identity, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(module) DO UPDATE SET
        ai_enabled = excluded.ai_enabled,
        license_acknowledged_at = CASE
          WHEN excluded.ai_enabled = 1 THEN excluded.license_acknowledged_at
          ELSE shared_corpus_module_preferences.license_acknowledged_at
        END,
        source_identity = CASE
          WHEN excluded.ai_enabled = 1 THEN excluded.source_identity
          ELSE shared_corpus_module_preferences.source_identity
        END,
        updated_at = excluded.updated_at
    `).run(name, enabled ? 1 : 0, enabled ? now : null, identity, now)
    return { module: name, enabled }
  }

  eligibleModules<T extends IndexModule>(installed: readonly T[]): T[] {
    const catalog = uniqueInstalledModules(installed)
    const preferences = new Map(this.preferenceRows().map(preference => [preference.module, preference]))
    return installed
      .filter(module => catalog.get(module.name) === module && supportsIndex(module))
      .filter(module => module.aiEligibility === 'public-domain' || acknowledged(module, preferences.get(module.name)))
      .map(module => {
        const sourceEpoch = preferences.get(module.name)?.source_epoch
        return sourceEpoch ? { ...module, sourceEpoch } : module
      })
      .sort((left, right) => left.name.localeCompare(right.name))
  }
}
