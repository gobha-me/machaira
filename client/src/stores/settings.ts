import { defineStore } from 'pinia'
import { toRaw } from 'vue'
import {
  parseUserPreferences, parsePreferences, READER_TYPOGRAPHY_FIELDS, dyslexiaPresetValues, type ReaderFont, type ReaderPreferences, type ReadingMode, type UserPreferences
} from '@machaira/scripture'
import { api } from '../services/api'
import { AccountCache } from '../services/accountCache'
import {
  DEFAULT_ACCENT_DARK,
  DEFAULT_ACCENT_LIGHT,
  TEXT_SCALE_MAX,
  TEXT_SCALE_MIN,
  TEXT_SCALE_STEP,
  type ReduceMotion,
  type ThemeId
} from '../theme'

const KEY = 'sword.settings.v1'
export type SetupPreferences = Pick<Partial<ReaderPreferences>,
  'defaultModuleName' | 'textScale' | 'extraSpacing' | 'browserVoiceURI' | 'readerFont' | 'simpleMode'>

type PatchedPreferenceField = typeof READER_TYPOGRAPHY_FIELDS[number]
// This cache key also carries the reading mode, so existing queued edits survive an upgrade.
type PendingTypography = Partial<Record<PatchedPreferenceField, number>>
type CachedPreferences = UserPreferences & {
  preferences: UserPreferences['preferences'] & { pendingTypography?: PendingTypography }
}

const settingsKey = (userId: string) => `${KEY}:${encodeURIComponent(userId)}`
// Components and setup callbacks can hold different Vue proxies for the same store.
const syncs = new WeakMap<object, AccountCache<CachedPreferences>>()

function parseCachedPreferences(value: unknown): CachedPreferences | null {
  const parsed = parseUserPreferences(value)
  if (!parsed) return null
  // Keep edit revisions alongside the local snapshot so pending edits survive a reload.
  const stored = (value as CachedPreferences).preferences.pendingTypography
  const pendingTypography: PendingTypography = {}
  for (const field of READER_TYPOGRAPHY_FIELDS) {
    const revision = stored?.[field]
    if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0 &&
        revision <= parsed.updated_at && parsed.preferences[field] !== undefined) {
      pendingTypography[field] = revision
    }
  }
  if (Object.keys(pendingTypography).length === 0) return parsed
  return { ...parsed, preferences: { ...parsed.preferences, pendingTypography } }
}

function savePreferences(value: CachedPreferences): Promise<UserPreferences> {
  const { pendingTypography, ...preferences } = value.preferences
  for (const field of READER_TYPOGRAPHY_FIELDS) {
    if (pendingTypography?.[field] === undefined) delete preferences[field]
  }
  return api.savePreferences({ preferences, updated_at: value.updated_at })
}

function samePreference(a: UserPreferences['preferences'], b: UserPreferences['preferences'], field: PatchedPreferenceField): boolean {
  if (field !== 'dyslexiaPresetSnapshot') return a[field] === b[field]
  const left = a.dyslexiaPresetSnapshot
  const right = b.dyslexiaPresetSnapshot
  if (!left || !right) return left === right
  return left.theme === right.theme && left.readerFont === right.readerFont
    && left.extraSpacing === right.extraSpacing && left.lineHeight === right.lineHeight
}

function acknowledgePreferences(
  current: CachedPreferences, submitted: CachedPreferences, remote: UserPreferences
): CachedPreferences {
  const { pendingTypography, ...preferences } = current.preferences
  if (!pendingTypography || !submitted.preferences.pendingTypography) return current
  const remaining = { ...pendingTypography }
  for (const field of READER_TYPOGRAPHY_FIELDS) {
    const revision = submitted.preferences.pendingTypography[field]
    if (revision !== undefined && remaining[field] === revision &&
        samePreference(remote.preferences, submitted.preferences, field)) {
      delete remaining[field]
    }
  }
  return {
    ...current,
    preferences: Object.keys(remaining).length ? { ...preferences, pendingTypography: remaining } : preferences
  }
}

function defaults(): ReaderPreferences {
  return {
    theme: 'paper',
    accent: DEFAULT_ACCENT_LIGHT,
    textScale: 1,
    extraSpacing: false,
    lineHeight: 1.85,
    maxLineWidth: 620,
    verseLayout: 'paragraph',
    readingMode: undefined,
    readerFont: null,
    dyslexiaPresetSnapshot: null,
    followAlong: true,
    browserVoiceURI: null,
    drawApocrypha: true,
    alwaysCite: true,
    showFootnotes: true,
    showStrongs: false,
    tapWordForTools: true,
    studyPartnerOpen: false,
    simpleMode: false,
    defaultModuleName: null,
    compareModuleNames: null,
    commentaryModuleName: null,
    reduceMotion: 'system'
  }
}

export const useSettings = defineStore('settings', {
  state: defaults,
  getters: {
    // The effective accent (prototype falls back to a warmer accent in dark mode).
    effectiveAccent(state): string {
      if (state.accent) return state.accent
      return state.theme === 'ink' ? DEFAULT_ACCENT_DARK : DEFAULT_ACCENT_LIGHT
    },
    effectiveReadingMode: (state): ReadingMode => state.readingMode ?? 'scroll',
    dyslexiaFriendly: (state): boolean => state.dyslexiaPresetSnapshot != null,
    textScalePct(state): string {
      return `${Math.round(state.textScale * 100)}%`
    }
  },
  actions: {
    activateUser(userId: string | null) {
      syncs.get(toRaw(this))?.activate(null)
      this.$reset()
      if (!userId) {
        syncs.delete(toRaw(this))
        return
      }
      try {
        const legacy = localStorage.getItem(KEY)
        if (legacy !== null) {
          if (localStorage.getItem(settingsKey(userId)) === null) {
            const preferences = parsePreferences(JSON.parse(legacy))
            if (preferences) localStorage.setItem(settingsKey(userId), JSON.stringify({ preferences, updated_at: 0 }))
          }
          // Consume the global value only once, even if this account already has server prefs.
          localStorage.removeItem(KEY)
        }
      } catch {
        // Migration and cache access are best effort when storage is corrupt or unavailable.
      }
      const sync = new AccountCache<CachedPreferences>({
        key: settingsKey,
        parse: parseCachedPreferences,
        get: () => api.preferences(),
        put: savePreferences,
        apply: (value) => {
          const { pendingTypography, ...preferences } = value.preferences
          this.$patch({ ...defaults(), ...preferences })
        },
        reconcileSave: acknowledgePreferences
      })
      syncs.set(toRaw(this), sync)
      sync.activate(userId)
    },
    async restore(): Promise<void> {
      await syncs.get(toRaw(this))?.restore()
    },
    async saveSetupPreferences(choices: SetupPreferences): Promise<boolean> {
      const sync = syncs.get(toRaw(this))
      if (!sync) return false
      if (Object.keys(choices).length === 0) return true
      const remote = await api.preferences()
      if (sync !== syncs.get(toRaw(this))) return false
      const local = sync.current
      const latest: CachedPreferences | null = local && local.updated_at > (remote?.updated_at ?? -1) ? local : remote
      const { pendingTypography: _pending, ...preferences } = latest?.preferences ?? {}
      const saved = await api.savePreferences({
        preferences: { ...preferences, ...choices },
        updated_at: Math.max(Date.now(), (latest?.updated_at ?? 0) + 1)
      })
      if (sync !== syncs.get(toRaw(this))) return false
      for (const key of Object.keys(choices) as (keyof SetupPreferences)[]) {
        if (saved.preferences[key] !== choices[key]) throw new Error('Your choices could not be saved. Try again.')
      }
      return true
    },
    persist(...changedPreferences: PatchedPreferenceField[]) {
      const sync = syncs.get(toRaw(this))
      if (!sync) return
      const preferences: CachedPreferences['preferences'] = { ...this.$state }
      if (preferences.browserVoiceURI === null) delete preferences.browserVoiceURI
      // An absent preference in the account snapshot only has a display default.
      for (const field of READER_TYPOGRAPHY_FIELDS) {
        if (!changedPreferences.includes(field) && sync.current?.preferences[field] === undefined) {
          delete preferences[field]
        }
      }
      const pendingTypography = { ...sync.current?.preferences.pendingTypography }
      for (const field of changedPreferences) pendingTypography[field] = (sync.current?.updated_at ?? 0) + 1
      if (Object.keys(pendingTypography).length) preferences.pendingTypography = pendingTypography
      sync.update({ preferences })
    },
    // A manual adjustment dismisses the preset without restoring the snapshot.
    dismissDyslexiaPresetIf(changed: boolean): PatchedPreferenceField[] {
      if (!changed || !this.dyslexiaPresetSnapshot) return []
      this.dyslexiaPresetSnapshot = null
      return ['dyslexiaPresetSnapshot']
    },
    setDyslexiaFriendly(enabled: boolean) {
      if (enabled === this.dyslexiaFriendly) return
      if (enabled) {
        this.dyslexiaPresetSnapshot = {
          theme: this.theme, readerFont: this.readerFont ?? null, extraSpacing: this.extraSpacing, lineHeight: this.lineHeight
        }
        this.$patch(dyslexiaPresetValues(this.theme))
      } else {
        const snapshot = this.dyslexiaPresetSnapshot
        if (snapshot) this.$patch(snapshot)
        this.dyslexiaPresetSnapshot = null
      }
      // Both typography edits and the snapshot must share one persisted revision.
      this.persist('readerFont', 'lineHeight', 'dyslexiaPresetSnapshot')
    },
    setSimpleMode(enabled: boolean) {
      this.simpleMode = enabled
      this.persist()
    },
    setTheme(theme: ThemeId) {
      const dismissed = this.dismissDyslexiaPresetIf(this.theme !== theme)
      this.theme = theme
      this.persist(...dismissed)
    },
    setReduceMotion(reduceMotion: ReduceMotion) {
      this.reduceMotion = reduceMotion
      this.persist()
    },
    setAccent(accent: string) {
      this.accent = accent
      this.persist()
    },
    setDefaultModule(name: string | null) {
      this.defaultModuleName = name
      this.persist()
    },
    setCompareModules(names: string[]) {
      this.compareModuleNames = names
      this.persist()
    },
    setCommentaryModule(name: string | null) {
      this.commentaryModuleName = name
      this.persist()
    },
    bumpTextScale(delta: number) {
      const next = Math.min(
        TEXT_SCALE_MAX,
        Math.max(TEXT_SCALE_MIN, Math.round((this.textScale + delta) / TEXT_SCALE_STEP) * TEXT_SCALE_STEP)
      )
      this.textScale = Math.round(next * 100) / 100
      this.persist()
    },
    setLineHeight(height: number) {
      const dismissed = this.dismissDyslexiaPresetIf(this.lineHeight !== height)
      this.lineHeight = height
      this.persist('lineHeight', ...dismissed)
    },
    setMaxLineWidth(width: number) {
      this.maxLineWidth = width
      this.persist('maxLineWidth')
    },
    setReaderFont(font: ReaderFont | null) {
      const dismissed = this.dismissDyslexiaPresetIf((this.readerFont ?? null) !== font)
      this.readerFont = font
      this.persist('readerFont', ...dismissed)
    },
    setReadingMode(mode: ReadingMode) {
      this.readingMode = mode
      this.persist('readingMode')
    },
    setVerseLayout(layout: ReaderPreferences['verseLayout']) {
      this.verseLayout = layout
      this.persist('verseLayout')
    },
    toggle(
      key:
        | 'extraSpacing'
        | 'followAlong'
        | 'drawApocrypha'
        | 'alwaysCite'
        | 'showFootnotes'
        | 'showStrongs'
        | 'tapWordForTools'
        | 'studyPartnerOpen'
    ) {
      const dismissed = this.dismissDyslexiaPresetIf(key === 'extraSpacing')
      this[key] = !this[key]
      this.persist(...dismissed)
    }
  }
})
