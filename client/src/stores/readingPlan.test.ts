// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { api } from '../services/api'
import { readingPlanDb } from '../services/db'
import { PLAN_DAYS } from '../services/plan'
import { localCalendarDay, useReadingPlan } from './readingPlan'

const remote = { planId: 'bible-year', version: 1, updatedAt: 1, enabled: true, startedOn: '2026-09-28', marked: ['Gen/1'] }

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(readingPlanDb, 'get').mockResolvedValue(undefined)
  vi.spyOn(api, 'readingPlan').mockResolvedValue(remote)
  vi.spyOn(api, 'savePlan').mockResolvedValue(remote)
  vi.spyOn(api, 'planProgress').mockResolvedValue(remote)
  setActivePinia(createPinia())
  useReadingPlan().activateUser('reader')
  vi.useFakeTimers()
})
afterEach(() => {
  useReadingPlan().stopClock()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('reading-plan calendar clock', () => {
  it('updates already-observed readings at local midnight without reloading', async () => {
    vi.setSystemTime(new Date(2026, 8, 28, 23, 59, 59))
    const plan = useReadingPlan()
    plan.startDate = new Date(2026, 8, 28).getTime()
    plan.startClock()
    const initial = plan.todayLabel
    expect(plan.currentDay).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(plan.currentDay).toBe(2)
    expect(plan.todayLabel).not.toBe(initial)
  })

  it('refreshes on focus and visibility changes after a suspended clock', () => {
    vi.setSystemTime(new Date(2026, 8, 28, 10))
    const plan = useReadingPlan()
    plan.startDate = new Date(2026, 8, 28).getTime()
    plan.startClock()
    expect(plan.currentDay).toBe(1)
    vi.setSystemTime(new Date(2026, 9, 1, 10))
    window.dispatchEvent(new Event('focus'))
    expect(plan.currentDay).toBe(4)
    vi.setSystemTime(new Date(2026, 9, 2, 10))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(plan.currentDay).toBe(5)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('stops timers and event listeners on cleanup and avoids duplicate clocks', () => {
    vi.setSystemTime(new Date(2026, 8, 28))
    const plan = useReadingPlan()
    plan.startClock()
    plan.startClock()
    expect(vi.getTimerCount()).toBe(1)
    plan.stopClock()
    expect(vi.getTimerCount()).toBe(0)
    const day = plan.calendarDay
    vi.setSystemTime(new Date(2026, 8, 29))
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(plan.calendarDay).toBe(day)
  })

  it('counts calendar dates across 23- and 25-hour daylight-saving days', () => {
    const previousZone = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      const springStart = new Date(2026, 2, 8).getTime()
      const springNext = new Date(2026, 2, 9).getTime()
      const autumnStart = new Date(2026, 10, 1).getTime()
      const autumnNext = new Date(2026, 10, 2).getTime()
      expect(springNext - springStart).toBe(23 * 60 * 60 * 1000)
      expect(autumnNext - autumnStart).toBe(25 * 60 * 60 * 1000)
      expect(localCalendarDay(springNext) - localCalendarDay(springStart)).toBe(1)
      expect(localCalendarDay(autumnNext) - localCalendarDay(autumnStart)).toBe(1)
      const plan = useReadingPlan()
      plan.startDate = springStart
      vi.setSystemTime(springNext)
      plan.refreshCalendar()
      expect(plan.currentDay).toBe(2)
    } finally {
      if (previousZone === undefined) delete process.env.TZ
      else process.env.TZ = previousZone
    }
  })

  it('clamps dates before the start and after the plan window', () => {
    const plan = useReadingPlan()
    plan.startDate = new Date(2026, 8, 28).getTime()
    vi.setSystemTime(new Date(2026, 8, 27))
    plan.refreshCalendar()
    expect(plan.currentDay).toBe(1)
    vi.setSystemTime(new Date(2028, 8, 28))
    plan.refreshCalendar()
    expect(plan.currentDay).toBe(365)
  })
})

describe('reading-plan restoration guard', () => {
  it('shares an in-flight restoration and does not accept a second default state', async () => {
    let resolve!: (record: Awaited<ReturnType<typeof api.readingPlan>>) => void
    const get = vi.mocked(api.readingPlan).mockReturnValueOnce(new Promise(done => { resolve = done }))
    const plan = useReadingPlan()
    const first = plan.load()
    const second = plan.load()
    expect(plan.loading).toBe(true)
    expect(get).toHaveBeenCalledOnce()
    resolve(remote)
    await Promise.all([first, second])
    expect(plan.loaded).toBe(true)
    expect(plan.loading).toBe(false)
    expect(plan.completed).toEqual(new Set(['Gen/1']))
  })

  it('blocks every progress mutation and persistence until restoration succeeds', async () => {
    let reject!: (error: Error) => void
    const get = vi.mocked(api.readingPlan).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail }))
    const save = vi.mocked(api.planProgress)
    const plan = useReadingPlan()
    const loading = plan.load()
    const assertProtected = () => {
      plan.toggle()
      plan.markChapterRead('Gen', 1)
      plan.markDayRead(0)
      plan.toggleDay(1)
      plan.toggleChapter('Gen', 2)
      plan.reset()
      plan.persist()
      expect(plan.enabled).toBe(false)
      expect(plan.completed.size).toBe(0)
      expect(save).not.toHaveBeenCalled()
    }
    assertProtected()
    reject(new Error('Offline'))
    await expect(loading).rejects.toThrow('Offline')
    assertProtected()
    get.mockResolvedValueOnce(remote)
    await plan.load()
    expect(plan.loaded).toBe(true)
    expect(plan.completed).toEqual(new Set(['Gen/1']))
    plan.markChapterRead('Gen', 2)
    expect(save).toHaveBeenCalledExactlyOnceWith(1, [{ op: 'mark', keys: ['Gen/2'] }])
    expect([...plan.completed]).toEqual(['Gen/1', 'Gen/2'])
  })
})

describe('annual reading-plan completion', () => {
  it('records a scheduled chapter once and ignores chapters outside the schedule', () => {
    const save = vi.mocked(api.planProgress)
    const plan = useReadingPlan()
    plan.loaded = true
    plan.version = 1
    plan.enabled = true

    plan.markChapterRead('Gen', 1)
    plan.markChapterRead('Gen', 1)
    plan.markChapterRead('Tob', 1)
    plan.markChapterRead('Gen', 0)
    plan.markChapterRead('Gen', 51)

    expect(plan.chaptersRead).toBe(1)
    expect(plan.isChapterRead('Gen', 1)).toBe(true)
    expect(save).toHaveBeenCalledExactlyOnceWith(1, [{ op: 'mark', keys: ['Gen/1'] }])
  })

  it('preserves valid saved progress and excludes invalid keys from the count, percentage, and pace', async () => {
    const startDate = new Date(2026, 8, 28).getTime()
    vi.setSystemTime(new Date(2026, 8, 29, 12))
    const completed = ['Gen/1', 'Gen/2', 'Gen/3', 'Gen/4', 'Gen/5']
    vi.mocked(api.readingPlan).mockResolvedValue({
      ...remote, marked: [...completed, 'Tob/1', 'Gen/0', 'Gen/51']
    })
    const plan = useReadingPlan()

    await plan.load()

    expect(plan.enabled).toBe(true)
    expect(plan.startDate).toBe(startDate)
    expect(plan.completed).toEqual(new Set(completed))
    expect(plan.chaptersRead).toBe(5)
    expect(plan.percent).toBe(0)
    expect(plan.expectedChapters).toBe(6)
    expect(plan.behindBy).toBe(1)
    expect(plan.onTrack).toBe(false)
  })

  it('reports 1,189 chapters and 100% after completing all scheduled days', () => {
    const plan = useReadingPlan()

    plan.loaded = true
    for (let day = 0; day < PLAN_DAYS; day++) plan.markDayRead(day)

    expect(plan.chaptersRead).toBe(1189)
    expect(plan.totalChapters).toBe(1189)
    expect(plan.percent).toBe(100)
  })
})
