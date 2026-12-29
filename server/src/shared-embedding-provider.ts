import type { MachairaDatabase } from './database.js'
import type { SecretStore } from './secrets.js'
import type { IndexModule, IndexProvider } from './semantic-index-signatures.js'
import { legacyReadyRun, promoteSharedEmbeddingRun } from './shared-embedding-promotion.js'
import { legacyCorpusAcknowledgements, SharedSemanticCorpus } from './semantic-corpus.js'

const LEGACY_EMBEDDING_KEY = 'embedding-provider-api-key'
export const SHARED_EMBEDDING_KEY = 'shared-embedding-api-key'

interface LegacyEmbeddingProvider {
  user_id: string
  kind: string
  base_url: string
  model: string
  batch_size: number
}

interface PromotionOptions {
  modules: readonly IndexModule[]
  defaultProvider?: IndexProvider
  verifiedRunId?: string
  unverifiedConsentModules?: ReadonlySet<string> | 'all'
}

function selectedAdmin(db: MachairaDatabase) {
  const provider = db.prepare(`
    SELECT config.user_id, config.kind, config.base_url, config.model, config.batch_size
    FROM embedding_provider_configs AS config
    JOIN users AS account ON account.id = config.user_id
    WHERE account.role = 'admin'
    ORDER BY account.created_at, account.id
    LIMIT 1
  `).get() as LegacyEmbeddingProvider | undefined
  if (provider) return { provider, owner: provider.user_id }
  const firstAdmin = db.prepare(`
    SELECT id FROM users WHERE role = 'admin' ORDER BY created_at, id LIMIT 1
  `).get() as { id: string } | undefined
  return { provider, owner: firstAdmin?.id ?? null }
}

function carryOverComplete(db: MachairaDatabase): boolean {
  return db.prepare('SELECT 1 FROM shared_embedding_provider WHERE id = 1').get() !== undefined
}

export function pendingLegacyEmbeddingRunId(db: MachairaDatabase): string | undefined {
  if (carryOverComplete(db)) return undefined
  return legacyReadyRun(db, selectedAdmin(db).owner)?.id
}

export function needsSharedEmbeddingCatalog(db: MachairaDatabase): boolean {
  if (carryOverComplete(db)) return false
  const { owner } = selectedAdmin(db)
  return legacyReadyRun(db, owner) !== undefined || legacyCorpusAcknowledgements(db, owner).length > 0
}

/** The singleton row records the one-time carry-over even without a saved embedder. */
export function migrateSharedEmbeddingProvider(
  db: MachairaDatabase, secrets: SecretStore, promotion?: PromotionOptions
): void {
  db.transaction(() => {
    if (carryOverComplete(db)) return

    const { provider, owner } = selectedAdmin(db)
    const acknowledgements = legacyCorpusAcknowledgements(db, owner)
    if (acknowledgements.length > 0 && !promotion) {
      throw new Error('Installed corpus catalog is required for shared embedding migration')
    }
    db.prepare(`
      INSERT INTO shared_embedding_provider (id, kind, base_url, model, batch_size)
      VALUES (1, ?, ?, ?, ?)
    `).run(provider?.kind ?? null, provider?.base_url ?? null, provider?.model ?? null, provider?.batch_size ?? null)

    if (provider) {
      const apiKey = secrets.get(provider.user_id, LEGACY_EMBEDDING_KEY)
      if (apiKey !== null) secrets.setDeployment(SHARED_EMBEDDING_KEY, apiKey)
    }
    if (promotion) {
      const unverified = promotion.unverifiedConsentModules
      if (unverified !== 'all') {
        new SharedSemanticCorpus(db).carryOver(
          acknowledgements.filter(acknowledgement => !unverified?.has(acknowledgement.module)),
          promotion.modules
        )
      }
      const run = legacyReadyRun(db, owner)
      const expected = provider
        ? { kind: provider.kind, baseUrl: provider.base_url, model: provider.model }
        : promotion.defaultProvider
      if (run && expected && run.id === promotion.verifiedRunId) promoteSharedEmbeddingRun(db, run, expected, promotion.modules)
    }
  }).immediate()
}
