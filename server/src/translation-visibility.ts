import type { MachairaDatabase } from './database.js'
import type { RepoModuleInfo } from './sword.js'
import type { AuthUser } from './auth.js'
import { validModuleName } from '@machaira/scripture'

export interface TranslationReferences {
  visibleAccounts: number
  memberPins: number
  adminPinned: boolean
  total: number
}

export type PersonalModuleInfo = RepoModuleInfo & {
  visible?: boolean
  references?: TranslationReferences
}

/** Visibility preferences only: this service has no filesystem or cleanup operations. */
export class TranslationVisibilityService {
  constructor(private readonly db: MachairaDatabase) {}

  setVisible(userId: string, module: string, visible: boolean): void {
    if (visible) this.db.prepare('DELETE FROM hidden_scripture_translations WHERE user_id = ? AND module = ?').run(userId, module)
    else this.db.prepare('INSERT OR IGNORE INTO hidden_scripture_translations (user_id, module) VALUES (?, ?)').run(userId, module)
  }

  setPinned(module: string, pinned: boolean): void {
    if (pinned) this.db.prepare('INSERT OR IGNORE INTO pinned_scripture_translations (module) VALUES (?)').run(module)
    else this.db.prepare('DELETE FROM pinned_scripture_translations WHERE module = ?').run(module)
  }

  describe(modules: RepoModuleInfo[], user: Pick<AuthUser, 'id' | 'role'>): PersonalModuleInfo[] {
    const hidden = new Set((this.db.prepare('SELECT module FROM hidden_scripture_translations WHERE user_id = ?')
      .all(user.id) as { module: string }[]).map(row => row.module))
    const counts = user.role === 'admin' ? this.counts() : null
    return modules.map(module => {
      if (!module.installed || module.kind !== 'scripture') return module
      const visible = !hidden.has(module.name)
      if (!counts) return { ...module, visible }
      const visibleAccounts = counts.accounts - (counts.hidden.get(module.name) ?? 0)
      const memberPins = counts.memberPins.get(module.name) ?? 0
      const adminPinned = counts.adminPins.has(module.name)
      return { ...module, visible, references: {
        visibleAccounts, memberPins, adminPinned, total: visibleAccounts + memberPins + Number(adminPinned)
      } }
    })
  }

  private counts() {
    // Disabled accounts retain their settings and therefore count conservatively.
    // A default or explicit compare selection counts as one pin per account/module;
    // a null compare list is the implicit visible set, not an extra pin.
    const accounts = (this.db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n
    const hidden = new Map((this.db.prepare('SELECT module, count(*) AS n FROM hidden_scripture_translations GROUP BY module')
      .all() as { module: string; n: number }[]).map(row => [row.module, row.n]))
    const adminPins = new Set((this.db.prepare('SELECT module FROM pinned_scripture_translations')
      .all() as { module: string }[]).map(row => row.module))
    const memberPins = new Map<string, number>()
    for (const row of this.db.prepare('SELECT preferences_json FROM user_preferences').all() as { preferences_json: string }[]) {
      let preferences: { defaultModuleName?: unknown; compareModuleNames?: unknown } | null
      try { preferences = JSON.parse(row.preferences_json) as typeof preferences } catch { continue }
      if (!preferences || typeof preferences !== 'object') continue
      const pins = new Set([preferences.defaultModuleName,
        ...(Array.isArray(preferences.compareModuleNames) ? preferences.compareModuleNames : [])].filter(validModuleName))
      for (const name of pins) memberPins.set(name, (memberPins.get(name) ?? 0) + 1)
    }
    return { accounts, hidden, adminPins, memberPins }
  }
}
