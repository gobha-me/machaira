import { defineStore } from 'pinia'
import { api, ApiError, type ModuleInfo, type RepositoryDiagnostic, type TranslationAccess } from '../services/api'

const latestCatalogLoads = new WeakMap<object, { generation: number; promise: Promise<boolean>; error: string | null }>()

export type LibraryCategory = 'all' | 'installed' | 'scripture' | 'deuterocanon' | 'ancient-writings' | 'commentary' | 'lexicon'

const displayNames = typeof Intl !== 'undefined' && 'DisplayNames' in Intl
  ? new Intl.DisplayNames(['en'], { type: 'language' })
  : null

function languageLabel(code: string): string {
  if (!code) return 'Unknown'
  try { return displayNames?.of(code) ?? code } catch { return code }
}

function uniqueInstalled(modules: ModuleInfo[]): ModuleInfo[] {
  const seen = new Set<string>()
  return modules.filter((module) => module.installed && !seen.has(module.name) && Boolean(seen.add(module.name)))
}

function categoryMatches(module: ModuleInfo, category: LibraryCategory): boolean {
  if (category === 'all') return true
  if (category === 'installed') return module.installed
  if (category === 'scripture') return module.kind === 'scripture'
  if (category === 'deuterocanon') return module.collection === 'deuterocanon'
  if (category === 'ancient-writings') return module.collection === 'ancient-writings'
  return module.kind === category
}

export function catalogSearchText(module: ModuleInfo): string {
  return [module.name, module.description, module.abbreviation, module.language,
    languageLabel(module.language), module.repository, module.distributionLicense, module.tradition,
    module.collection, module.coverageSummary,
    module.collection === 'deuterocanon' ? 'apocrypha deuterocanon' : '',
    ...module.coverage].filter(Boolean).join(' ').toLocaleLowerCase()
}

export const useLibrary = defineStore('library', {
  state: () => ({
    generation: 0,
    catalogRevision: 0,
    modules: [] as ModuleInfo[],
    diagnostics: [] as RepositoryDiagnostic[],
    usedCachedCatalog: false,
    refreshedAt: null as number | null,
    preferences: {} as Record<string, boolean>,
    progress: {} as Record<string, number>,
    installing: new Set<string>(),
    installIssues: {} as Record<string, { message: string; refreshRequired: boolean }>,
    removing: new Set<string>(),
    changingVisibility: new Set<string>(),
    loaded: false,
    loading: false,
    importing: false,
    error: null as string | null,
    query: '',
    language: '',
    category: 'all' as LibraryCategory
  }),
  getters: {
    installedModules(state): ModuleInfo[] { return uniqueInstalled(state.modules) },
    installedBibles(): ModuleInfo[] { return this.installedModules.filter((module) => module.kind === 'scripture' && module.visible !== false) },
    installedGeneralBooks(): ModuleInfo[] { return this.installedModules.filter((module) => module.kind === 'general-book') },
    installedDicts(): ModuleInfo[] { return this.installedModules.filter((module) => module.kind === 'lexicon') },
    installedCommentaries(): ModuleInfo[] { return this.installedModules.filter((module) => module.kind === 'commentary') },
    installedCount(): number { return this.installedModules.length },
    languages(state): Array<{ code: string; label: string; count: number }> {
      const counts = new Map<string, number>()
      for (const module of state.modules) counts.set(module.language, (counts.get(module.language) ?? 0) + 1)
      return [...counts].map(([code, count]) => ({ code, label: languageLabel(code), count }))
        .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label))
    },
    filteredModules(state): ModuleInfo[] {
      const terms = state.query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
      return state.modules.filter((module) => {
        if (!categoryMatches(module, state.category) || (state.language && module.language !== state.language)) return false
        const haystack = catalogSearchText(module)
        return terms.every((term) => haystack.includes(term))
      }).sort((left, right) => Number(right.installed) - Number(left.installed)
        || Number(right.collection === 'deuterocanon') - Number(left.collection === 'deuterocanon')
        || left.description.localeCompare(right.description))
    },
    repositoryProblems(state): RepositoryDiagnostic[] {
      return state.diagnostics.filter((repo) => repo.status === 'failed')
    }
  },
  actions: {
    isInstalled(name: string): boolean { return this.modules.some((module) => module.name === name && module.installed) },
    async load(force = false, refreshRepositories = force): Promise<boolean> {
      if (this.loaded && !force) return true
      const generation = this.generation
      const pending = latestCatalogLoads.get(this)
      if (!force && this.loading && pending?.generation === generation) return pending.promise
      const revision = ++this.catalogRevision
      const current = () => generation === this.generation && revision === this.catalogRevision
      // Superseded callers (including source operations) need the authoritative
      // reload's result, not a spurious error from their own obsolete response.
      const latestResult = () => generation === this.generation
        ? latestCatalogLoads.get(this)?.promise ?? false : false
      this.loading = true
      this.error = null
      let failure: string | null = null
      const promise = (async () => {
        try {
          const [catalog, preferences] = await Promise.all([api.catalog(refreshRepositories), api.corpusPreferences()])
          if (!current()) return latestResult()
          this.modules = catalog.modules
          this.diagnostics = catalog.diagnostics.repositories
          this.usedCachedCatalog = catalog.diagnostics.usedCachedCatalog
          this.refreshedAt = catalog.diagnostics.refreshedAt
          this.preferences = preferences
          this.loaded = true
          // A successful fresh catalog resolves a failed post-install refresh.
          // It also supersedes any installation failure for a now-installed source.
          this.installIssues = Object.fromEntries(Object.entries(this.installIssues).filter(([id, issue]) =>
            !issue.refreshRequired && !catalog.modules.some(module => module.id === id && module.installed)))
          return true
        } catch (error) {
          if (!current()) return latestResult()
          failure = error instanceof Error ? error.message : 'Could not refresh catalog'
          this.error = failure
          return false
        } finally {
          if (current()) this.loading = false
        }
      })()
      latestCatalogLoads.set(this, { generation, promise, get error() { return failure } })
      return promise
    },
    async refreshInstalled(): Promise<void> { await this.load(true, false) },
    async install(module: ModuleInfo): Promise<void> {
      const current = this.modules.find(candidate => candidate.id === module.id)
      if (!current?.repository || current.installed || this.installing.has(current.id)
        || this.installIssues[current.id]?.refreshRequired) return
      module = current
      const generation = this.generation
      const priorIssue = this.installIssues[module.id]
      if (priorIssue && this.error === priorIssue.message) this.error = null
      delete this.installIssues[module.id]
      this.installing.add(module.id)
      this.progress = { ...this.progress, [module.id]: 0 }
      try {
        await api.install(current.repository, module.name, (pct) => {
          if (generation === this.generation) this.progress = { ...this.progress, [module.id]: pct }
        })
        if (generation !== this.generation) return
        const refreshed = await this.load(true, false)
        if (generation !== this.generation) return
        if (!refreshed) {
          const failure = latestCatalogLoads.get(this)?.error ?? 'Try refreshing again'
          const message = `Installed ${module.name}, but the catalog refresh failed: ${failure}`
          this.installIssues[module.id] = { message, refreshRequired: true }
          // Another operation may already have presented the applicable error.
          // Do not overwrite or wrap that message when an older load settles.
          if (this.error === failure || this.error === null) this.error = message
        }
      } catch (error) {
        if (generation !== this.generation) return
        const message = `Install failed for ${module.name}: ${(error as Error).message}`
        this.installIssues[module.id] = { message, refreshRequired: false }
        this.error = message
      } finally {
        if (generation === this.generation) {
          this.installing.delete(module.id)
          const { [module.id]: _removed, ...rest } = this.progress
          this.progress = rest
        }
      }
    },
    async setTranslationVisibility(name: string, visible: boolean): Promise<void> {
      await this.updateTranslationAccess(name, () => api.setTranslationVisibility(name, visible))
    },
    async setTranslationPin(name: string, pinned: boolean): Promise<void> {
      await this.updateTranslationAccess(name, () => api.setTranslationPin(name, pinned))
    },
    async updateTranslationAccess(name: string, operation: () => Promise<TranslationAccess>): Promise<void> {
      if (this.changingVisibility.has(name)) return
      const generation = this.generation
      this.changingVisibility.add(name)
      try {
        const result = await operation()
        if (generation !== this.generation) return
        // Apply the confirmed preference immediately; refresh the authoritative
        // catalog to supersede any older in-flight catalog response.
        this.modules = this.modules.map(module => module.installed && module.name === name
          ? { ...module, ...result } : module)
        await this.load(true, false)
      } catch (error) {
        if (generation !== this.generation) return
        throw error
      } finally {
        if (generation === this.generation) this.changingVisibility.delete(name)
      }
    },
    async uninstall(name: string, confirmedBytes?: number | 'unknown'): Promise<void> {
      if (this.removing.has(name)) return
      const generation = this.generation
      this.removing.add(name)
      try {
        const removal = confirmedBytes === undefined ? api.uninstall(name) : api.uninstall(name, confirmedBytes)
        const cacheCleanupFailed = await removal.then(() => false, (error: unknown) => {
          if (error instanceof ApiError && error.status === 500
            && error.body?.error === 'Module is not installed. Speech cache cleanup failed.') return true
          throw error
        })
        if (generation !== this.generation) return
        const refreshed = await this.load(true, false)
        if (cacheCleanupFailed && generation === this.generation) {
          // The DELETE response confirms absence even if the catalog reload fails.
          if (!refreshed) this.modules = this.modules.filter(module => module.name !== name || !module.installed)
          const message = `${name} is no longer installed. Speech cache cleanup failed.`
          this.error = refreshed ? message : `${message} Refresh sources to update the catalog.`
        }
      } finally {
        this.removing.delete(name)
      }
    },
    async importSword(file: File): Promise<string[]> {
      const generation = this.generation
      this.importing = true
      this.error = null
      try {
        const modules = await api.importSword(file)
        if (generation !== this.generation) return []
        await this.load(true, false)
        if (generation !== this.generation) return []
        return modules
      } catch (error) {
        if (generation !== this.generation) return []
        this.error = (error as Error).message
        throw error
      } finally { if (generation === this.generation) this.importing = false }
    },
    async setAiEnabled(module: ModuleInfo, enabled: boolean): Promise<void> {
      const generation = this.generation
      if (enabled) await api.setCorpusPreference(module.name, true, module.corpusSourceIdentity)
      else await api.setCorpusPreference(module.name, false)
      if (generation !== this.generation) return
      this.preferences = { ...this.preferences, [module.name]: enabled }
    },
    resetPersonalData(): void {
      this.generation += 1
      latestCatalogLoads.delete(this)
      this.preferences = {}
      this.changingVisibility.clear()
      // Do not retain another account's visibility or admin-only counts in
      // the otherwise reusable shared catalog while the new account loads.
      this.modules = this.modules.map(({ visible: _visible, references: _references, ...module }) => module)
      this.progress = {}
      this.installing.clear()
      this.installIssues = {}
      this.loading = false
      this.importing = false
      this.error = null
      // The shared module catalog remains reusable, but preferences need a fresh load.
      this.loaded = false
    }
  }
})
