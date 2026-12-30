import type { MachairaDatabase } from './database.js'
import type { SecretStore } from './secrets.js'

const LEGACY_KEY = 'ai-provider-api-key'
export const STUDY_PARTNER_KEY = 'study-partner-api-key'

interface LegacyProvider {
  user_id: string
  kind: string
  base_url: string
  model: string
}

/**
 * The singleton row is also the carry-over receipt. An empty row means no
 * shared provider was configured on upgrade. Clearing must retain this row.
 */
export function migrateStudyPartnerProvider(db: MachairaDatabase, secrets: SecretStore): void {
  db.transaction(() => {
    if (db.prepare('SELECT 1 FROM study_partner_provider WHERE id = 1').get()) return

    const legacy = db.prepare(`
      SELECT config.user_id, config.kind, config.base_url, config.model
      FROM ai_provider_configs AS config
      JOIN users AS account ON account.id = config.user_id
      WHERE account.role = 'admin'
      ORDER BY account.created_at, account.id
      LIMIT 1
    `).get() as LegacyProvider | undefined

    const apiKey = legacy ? secrets.get(legacy.user_id, LEGACY_KEY) : null
    db.prepare(`
      INSERT INTO study_partner_provider (id, kind, base_url, model)
      VALUES (1, ?, ?, ?)
    `).run(legacy?.kind ?? null, legacy?.base_url ?? null, legacy?.model ?? null)
    if (apiKey !== null) secrets.setDeployment(STUDY_PARTNER_KEY, apiKey)
  }).immediate()
}
