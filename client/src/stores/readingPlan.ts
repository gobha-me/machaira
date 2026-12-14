import { defineStore } from 'pinia'
import type { MemberPlan, PlanImport, ProgressOperation } from '@machaira/scripture'
import { api, ApiError } from '../services/api'
import { readingPlanDb, type PlanRecord } from '../services/db'
import {
  chapterKey,
  chaptersThroughDay,
  daySlice,
  isPlanChapterKey,
  PLAN_DAYS,
  rangeLabel,
  TOTAL_CHAPTERS,
  type Reading
} from '../services/plan'

const DAY_MS = 86_400_000
const clocks = new WeakMap<object, () => void>()
const loads = new WeakMap<object, Promise<void>>()

export function localCalendarDay(ms: number): number {
  const date = new Date(ms)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}

const syncs = new WeakMap<object, Promise<void>>()

function calendarDate(ms: number): string {
  return new Date(localCalendarDay(ms) * DAY_MS).toISOString().slice(0, 10)
}

type Change =
  | { kind: 'progress'; operation: ProgressOperation }
  | { kind: 'metadata'; expectedVersion?: number; enabled: boolean; startedOn: string | null }
  | { kind: 'reset'; expectedVersion?: number; today: string }
  | { kind: 'import'; record: PlanImport }

function send(change: Change, version: number): Promise<MemberPlan> {
  switch (change.kind) {
    case 'metadata': return api.savePlan({ enabled: change.enabled, startedOn: change.startedOn }, change.expectedVersion ?? version)
    case 'progress': return api.planProgress(version, [change.operation])
    case 'reset': return api.resetPlan(change.today, change.expectedVersion ?? version)
    case 'import': return api.importPlan(change.record)
  }
}

function cacheKey(id: string) {
  return 'sword.reading-plan.v1.' + id
}

interface CachedPlan {
  base: MemberPlan | null
  pending: Change[]
}

interface ReadingPlanState extends CachedPlan {
  userId: string | null
  generation: number
  version: number
  syncError: string | null
  legacy: PlanImport | null
  importing: boolean
  importError: boolean
  calendarDay: number
  enabled: boolean
  startDate: number | null
  completed: Set<string>
  loaded: boolean
  loading: boolean
  loadError: string | null
}

export interface ReadingRow extends Reading {
  read: boolean
}

export const useReadingPlan = defineStore('readingPlan', {
  state: (): ReadingPlanState => ({
    userId: null,
    generation: 0,
    version: 0,
    base: null,
    pending: [],
    syncError: null,
    legacy: null,
    importing: false,
    importError: false,
    calendarDay: localCalendarDay(Date.now()),
    enabled: false,
    startDate: null,
    completed: new Set(),
    loaded: false,
    loading: false,
    loadError: null
  }),
  getters: {
    // Days since the plan began (0-based), clamped to the 365-day window.
    currentDayIndex(state): number {
      if (state.startDate == null) return 0
      const days = state.calendarDay - localCalendarDay(state.startDate)
      return Math.max(0, Math.min(PLAN_DAYS - 1, days))
    },
    currentDay(): number {
      return this.currentDayIndex + 1
    },
    todayReadings(state): ReadingRow[] {
      return daySlice(this.currentDayIndex).map((r) => ({
        ...r,
        read: state.completed.has(chapterKey(r.book, r.chapter))
      }))
    },
    todayLabel(): string {
      return rangeLabel(daySlice(this.currentDayIndex))
    },
    // First unread chapter of today's reading (or the first, if all read).
    firstUnreadToday(state): Reading | null {
      const today = daySlice(this.currentDayIndex)
      return today.find((r) => !state.completed.has(chapterKey(r.book, r.chapter))) ?? today[0] ?? null
    },
    chaptersRead(state): number {
      let count = 0
      for (const key of state.completed) {
        if (isPlanChapterKey(key)) count++
      }
      return count
    },
    totalChapters(): number {
      return TOTAL_CHAPTERS
    },
    percent(): number {
      return Math.round((this.chaptersRead / TOTAL_CHAPTERS) * 100)
    },
    // Chapters the reader "should" have finished by the end of today.
    expectedChapters(): number {
      return chaptersThroughDay(this.currentDayIndex)
    },
    behindBy(): number {
      return Math.max(0, this.expectedChapters - this.chaptersRead)
    },
    onTrack(): boolean {
      return this.chaptersRead >= this.expectedChapters
    },
    todayComplete(): boolean {
      return this.todayReadings.every((r) => r.read)
    },
    isChapterRead(state) {
      return (book: string, chapter: number): boolean => {
        const key = chapterKey(book, chapter)
        return isPlanChapterKey(key) && state.completed.has(key)
      }
    },
    isDayComplete(state) {
      return (day: number): boolean =>
        daySlice(day).every((r) => state.completed.has(chapterKey(r.book, r.chapter)))
    },
    readingsForDay() {
      return (day: number): ReadingRow[] =>
        daySlice(day).map((r) => ({
          ...r,
          read: this.completed.has(chapterKey(r.book, r.chapter))
        }))
    }
  },
  actions: {
    refreshCalendar(): void {
      this.calendarDay = localCalendarDay(Date.now())
    },
    startClock(): void {
      this.stopClock()
      let timer: ReturnType<typeof setTimeout>
      const tick = () => {
        this.refreshCalendar()
        clearTimeout(timer)
        const now = Date.now()
        const next = new Date(now)
        next.setHours(24, 0, 0, 0)
        timer = setTimeout(tick, Math.max(1, next.getTime() - now))
      }
      window.addEventListener('focus', tick)
      document.addEventListener('visibilitychange', tick)
      clocks.set(this, () => {
        clearTimeout(timer)
        window.removeEventListener('focus', tick)
        document.removeEventListener('visibilitychange', tick)
      })
      tick()
    },
    stopClock(): void {
      clocks.get(this)?.()
      clocks.delete(this)
    },
    activateUser(userId: string | null): void {
      const generation = this.generation + 1
      loads.delete(this)
      syncs.delete(this)
      this.$reset()
      this.generation = generation
      this.userId = userId
    },
    snapshot(): PlanRecord | null {
      if (!this.loaded || (!this.base && !this.pending.length)) return null
      return { id: 'plan', enabled: this.enabled, startDate: this.startDate, completed: [...this.completed] }
    },
    async load(): Promise<void> {
      this.refreshCalendar()
      const id = this.userId
      if (!id || this.loaded) return
      const existing = loads.get(this)
      if (existing) return existing
      const generation = this.generation
      this.loading = true
      const request = (async () => {
        try {
          const [record, result] = await Promise.all([
            readingPlanDb.get(),
            api.readingPlan().then(base => ({ base }), (error: unknown) => ({ error }))
          ])
          if (generation !== this.generation) return
          let cache: CachedPlan | null = null
          try {
            cache = JSON.parse(localStorage.getItem(cacheKey(id)) ?? 'null')
          } catch { /* A fresh server restore can still succeed. */ }
          if (cache?.pending?.length || ('error' in result && cache)) {
            this.pending = cache.pending
            this.restore(cache.base)
            if ('error' in result) this.syncError = 'Offline. Reading plan may be out of date.'
          } else if ('error' in result) {
            throw result.error
          } else {
            this.restore(result.base)
          }
          if (record) {
            this.legacy = { enabled: record.enabled, startDate: record.startDate == null ? null : calendarDate(record.startDate),
              completed: record.completed.filter(isPlanChapterKey) }
          }
          this.loadError = null
          this.loaded = true
          if (!this.legacy) this.persist()
          if (this.pending.length && !('error' in result)) await this.sync()
        } catch (error) {
          if (generation !== this.generation) return
          this.loadError = error instanceof Error && error.message.trim() ? error.message : 'Could not load this feature.'
          throw error
        } finally {
          if (generation === this.generation) {
            this.loading = false
            loads.delete(this)
          }
        }
      })()
      loads.set(this, request)
      return request
    },
    async answerImport(accept: boolean): Promise<void> {
      if (!this.legacy || this.importing || !this.userId) return
      const generation = this.generation
      const record = this.legacy
      this.importing = true
      this.importError = false
      try {
        await readingPlanDb.remove(() => {
          if (generation !== this.generation) throw new Error('Account changed')
          if (!accept) return
          const change: Change = { kind: 'import', record }
          // If storage is full, leave the device record available for another attempt.
          localStorage.setItem(cacheKey(this.userId!), JSON.stringify({ base: this.base, pending: [...this.pending, change] }))
          this.pending.push(change)
        })
        if (generation !== this.generation) return
        this.legacy = null
        this.persist()
        if (this.pending.length) await this.sync()
      } catch {
        if (generation === this.generation) this.importError = true
      } finally {
        if (generation === this.generation) this.importing = false
      }
    },
    persist(): void {
      if (!this.userId || !this.loaded) return
      try {
        localStorage.setItem(cacheKey(this.userId), JSON.stringify({ base: this.base, pending: this.pending }))
      } catch {
        this.syncError = 'Could not save the plan on this device. Keep this tab open until synced.'
      }
    },
    // Reapply only unacknowledged edits over the latest server response.
    restore(base: MemberPlan | null): void {
      this.base = base
      this.version = base?.version ?? 0
      this.enabled = base?.enabled ?? false
      this.startDate = base?.startedOn ? new Date(base.startedOn + 'T00:00:00').getTime() : null
      this.completed = new Set(base?.marked.filter(isPlanChapterKey))
      for (const change of this.pending) this.applyChange(change)
    },
    applyChange(change: Change): void {
      if (change.kind === 'progress') {
        for (const key of change.operation.keys) {
          if (change.operation.op === 'mark') this.completed.add(key)
          else this.completed.delete(key)
        }
      } else if (change.kind === 'metadata') {
        this.enabled = change.enabled
        this.startDate = change.startedOn ? new Date(change.startedOn + 'T00:00:00').getTime() : null
      } else if (change.kind === 'reset') {
        this.completed.clear()
        this.startDate = this.enabled ? new Date(change.today + 'T00:00:00').getTime() : null
      }
    },
    async sync(): Promise<void> {
      if (!this.loaded || !this.userId) return
      const existing = syncs.get(this)
      if (existing) return existing
      const generation = this.generation
      const task = (async () => {
        try {
          if (!this.pending.length) {
            const remote = await api.readingPlan()
            if (generation !== this.generation) return
            if (!this.pending.length) this.restore(remote)
          }
          while (this.pending.length) {
            const change = this.pending[0]
            const remote = await send(change, this.version)
            if (generation !== this.generation) return
            this.pending.shift()
            this.restore(remote)
            if (this.pending.length) this.persist()
          }
          this.syncError = null
          this.persist()
        } catch (error) {
          if (generation !== this.generation) return
          if (error instanceof ApiError && error.status === 412) {
            this.pending = []
            this.restore(error.body as unknown as MemberPlan | null)
            this.syncError = 'The plan changed on another device. Your pending changes were not applied. Review the updated plan.'
            this.persist()
          } else {
            this.syncError = 'Reading plan not synced. Retry when connected.'
          }
        } finally {
          if (generation === this.generation) syncs.delete(this)
        }
      })()
      syncs.set(this, task)
      return task
    },
    enqueue(change: Change): void {
      if (!this.loaded) return
      if (!this.version && !this.pending.length && change.kind === 'progress') {
        this.pending.push({ kind: 'metadata', enabled: this.enabled, startedOn: null })
      }
      // A progress response may include another device's metadata edit. Keep
      // the version the member actually saw, unless our own revision is queued.
      if ((change.kind === 'metadata' || change.kind === 'reset') && this.pending.every(item => item.kind === 'progress')) {
        change.expectedVersion = this.version
      }
      this.pending.push(change)
      this.applyChange(change)
      this.persist()
      void this.sync()
    },
    setEnabled(enabled: boolean): void {
      const start = this.startDate ?? (enabled ? Date.now() : null)
      this.enqueue({ kind: 'metadata', enabled, startedOn: start == null ? null : calendarDate(start) })
    },
    toggle(): void {
      this.setEnabled(!this.enabled)
    },
    progress(op: ProgressOperation['op'], keys: string[]): void {
      const changed = keys.filter(key => isPlanChapterKey(key) && this.completed.has(key) !== (op === 'mark'))
      if (changed.length) this.enqueue({ kind: 'progress', operation: { op, keys: changed } })
    },
    markChapterRead(book: string, chapter: number): void {
      this.progress('mark', [chapterKey(book, chapter)])
    },
    unmarkChapterRead(book: string, chapter: number): void {
      this.progress('unmark', [chapterKey(book, chapter)])
    },
    toggleChapter(book: string, chapter: number): void {
      if (this.isChapterRead(book, chapter)) this.unmarkChapterRead(book, chapter)
      else this.markChapterRead(book, chapter)
    },
    markDayRead(day: number): void {
      this.progress('mark', daySlice(day).map(r => chapterKey(r.book, r.chapter)))
    },
    unmarkDayRead(day: number): void {
      this.progress('unmark', daySlice(day).map(r => chapterKey(r.book, r.chapter)))
    },
    toggleDay(day: number): void {
      if (this.isDayComplete(day)) this.unmarkDayRead(day)
      else this.markDayRead(day)
    },
    reset(): void {
      this.enqueue({ kind: 'reset', today: calendarDate(Date.now()) })
    }
  }
})
