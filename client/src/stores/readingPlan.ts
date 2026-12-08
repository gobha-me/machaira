import { defineStore } from 'pinia'
import { readingPlanDb } from '../services/db'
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

function midnight(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

interface ReadingPlanState {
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
    async load(): Promise<void> {
      this.refreshCalendar()
      if (this.loaded) return
      const pending = loads.get(this)
      if (pending) return pending
      this.loading = true
      const request = (async () => {
        try {
          const rec = await readingPlanDb.get()
          if (rec) {
            const completed = new Set(rec.completed.filter(isPlanChapterKey))
            this.$patch({ enabled: rec.enabled, startDate: rec.startDate, completed })
          }
          this.loadError = null
          this.loaded = true
        } catch (error) {
          this.loadError = error instanceof Error && error.message.trim() ? error.message : 'Could not load this feature.'
          throw error
        } finally {
          this.loading = false
          loads.delete(this)
        }
      })()
      loads.set(this, request)
      return request
    },
    persist(): void {
      if (!this.loaded) return
      void readingPlanDb.save({
        id: 'plan',
        enabled: this.enabled,
        startDate: this.startDate,
        completed: [...this.completed].filter(isPlanChapterKey)
      })
    },
    setEnabled(v: boolean): void {
      if (!this.loaded) return
      this.enabled = v
      if (v && this.startDate == null) this.startDate = midnight(Date.now())
      this.persist()
    },
    toggle(): void {
      this.setEnabled(!this.enabled)
    },
    markChapterRead(book: string, chapter: number): void {
      if (!this.loaded) return
      const key = chapterKey(book, chapter)
      if (!isPlanChapterKey(key)) return
      if (this.completed.has(key)) return
      const next = new Set(this.completed)
      next.add(key)
      this.completed = next
      this.persist()
    },
    unmarkChapterRead(book: string, chapter: number): void {
      if (!this.loaded) return
      const key = chapterKey(book, chapter)
      if (!this.completed.has(key)) return
      const next = new Set(this.completed)
      next.delete(key)
      this.completed = next
      this.persist()
    },
    toggleChapter(book: string, chapter: number): void {
      if (this.isChapterRead(book, chapter)) this.unmarkChapterRead(book, chapter)
      else this.markChapterRead(book, chapter)
    },
    markDayRead(day: number): void {
      if (!this.loaded) return
      const next = new Set(this.completed)
      for (const r of daySlice(day)) next.add(chapterKey(r.book, r.chapter))
      this.completed = next
      this.persist()
    },
    unmarkDayRead(day: number): void {
      if (!this.loaded) return
      const next = new Set(this.completed)
      for (const r of daySlice(day)) next.delete(chapterKey(r.book, r.chapter))
      this.completed = next
      this.persist()
    },
    toggleDay(day: number): void {
      if (this.isDayComplete(day)) this.unmarkDayRead(day)
      else this.markDayRead(day)
    },
    reset(): void {
      if (!this.loaded) return
      this.completed = new Set()
      this.startDate = this.enabled ? midnight(Date.now()) : null
      this.persist()
    }
  }
})
