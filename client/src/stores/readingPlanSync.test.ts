// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { api, ApiError } from '../services/api'
import { readingPlanDb, exportAll } from '../services/db'
import { useReadingPlan } from './readingPlan'

const remote = { planId: 'bible-year', enabled: true, startedOn: '2026-03-08', version: 3, updatedAt: 1, marked: ['Gen/2'] }

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  vi.spyOn(api, 'readingPlan').mockResolvedValue(remote)
  vi.spyOn(readingPlanDb, 'get').mockResolvedValue(undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('drops late restores and never uses a different member’s offline data', async () => {
  const store = useReadingPlan()
  let resolve!: (plan: typeof remote) => void
  vi.mocked(api.readingPlan).mockReturnValueOnce(new Promise(done => { resolve = done }))
  store.activateUser('a')
  const pending = store.load()
  await vi.waitFor(() => expect(api.readingPlan).toHaveBeenCalled())
  store.activateUser(null)
  store.activateUser('b')
  await store.load()
  resolve({ ...remote, marked: ['Gen/1'] })
  await pending
  expect([...store.completed]).toEqual(['Gen/2'])
  store.activateUser('c')
  vi.mocked(api.readingPlan).mockRejectedValue(new Error('offline'))
  await expect(store.load()).rejects.toThrow('offline')
  store.markDayRead(0)
  expect(store.completed.size).toBe(0)
  expect(store.startDate).toBeNull()
  expect(store.loaded).toBe(false)
})

it.each([true, false])('requires consent and consumes legacy data once (import %s)', async accept => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 2, 9, 0, 1))
  const record = { id: 'plan' as const, enabled: true, startDate: new Date(2026, 2, 8).getTime(), completed: ['Gen/1'] }
  vi.mocked(readingPlanDb.get).mockResolvedValue(record)
  const remove = vi.spyOn(readingPlanDb, 'remove').mockImplementation(async claim => {
    claim()
    vi.mocked(readingPlanDb.get).mockResolvedValue(undefined)
  })
  const send = vi.spyOn(api, 'importPlan').mockResolvedValue({ ...remote, marked: ['Gen/1', 'Gen/2'] })
  const store = useReadingPlan()
  store.activateUser('a')
  await store.load()
  expect(store.legacy).toBeTruthy()
  expect(store.currentDay).toBe(2)
  expect(send).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  const exported = await exportAll([], [], store.snapshot())
  expect(JSON.parse(exported.json).readingPlan.completed).toEqual(['Gen/2'])
  await store.answerImport(accept)
  expect(remove).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledTimes(Number(accept))
  if (accept) expect(send).toHaveBeenCalledWith({ enabled: true, startDate: '2026-03-08', completed: ['Gen/1'] })
  expect(store.completed.has('Gen/1')).toBe(accept)
  store.activateUser('b')
  await store.load()
  expect(store.legacy).toBeNull()
})

it('retries only intended operations after an offline reload', async () => {
  const send = vi.spyOn(api, 'planProgress').mockRejectedValue(new Error('offline'))
  const store = useReadingPlan()
  store.activateUser('a')
  await store.load()
  store.markChapterRead('Gen', 3)
  await vi.waitFor(() => expect(store.syncError).toBeTruthy())
  setActivePinia(createPinia())
  const restored = useReadingPlan()
  restored.activateUser('a')
  vi.mocked(api.readingPlan).mockRejectedValue(new Error('offline'))
  await restored.load()
  expect(restored.completed.has('Gen/3')).toBe(true)
  send.mockResolvedValue({ ...remote, marked: ['Gen/3', 'Gen/4'] })
  await restored.sync()
  expect(send).toHaveBeenLastCalledWith(3, [{ op: 'mark', keys: ['Gen/3'] }])
  expect([...restored.completed]).toEqual(['Gen/3', 'Gen/4'])
  expect(restored.syncError).toBeNull()
})

it('keeps edits made during a save and sends the next operation against the acknowledged version', async () => {
  const store = useReadingPlan()
  store.activateUser('a')
  await store.load()
  let resolve!: (plan: typeof remote) => void
  const metadata = vi.spyOn(api, 'savePlan').mockReturnValue(new Promise(done => { resolve = done }))
  const progress = vi.spyOn(api, 'planProgress').mockResolvedValue({ ...remote, marked: ['Gen/3'], version: 4 })
  store.toggle()
  store.markChapterRead('Gen', 3)
  expect(metadata).toHaveBeenCalledWith({ enabled: false, startedOn: remote.startedOn }, 3)
  expect(progress).not.toHaveBeenCalled()
  resolve({ ...remote, version: 4, enabled: false })
  await store.sync()
  expect(progress).toHaveBeenCalledWith(4, [{ op: 'mark', keys: ['Gen/3'] }])
  expect(store.pending).toEqual([])
})

it('discards a delayed write response after switching accounts', async () => {
  const store = useReadingPlan()
  store.activateUser('a')
  await store.load()
  let resolve!: (plan: typeof remote) => void
  vi.spyOn(api, 'planProgress').mockReturnValue(new Promise(done => { resolve = done }))
  store.markChapterRead('Gen', 3)
  const saving = store.sync()
  store.activateUser(null)
  store.activateUser('b')
  vi.mocked(api.readingPlan).mockResolvedValue(null)
  await store.load()
  resolve({ ...remote, marked: ['Gen/3'] })
  await saving
  expect(store.enabled).toBe(false)
  expect(store.startDate).toBeNull()
  expect(store.snapshot()).toBeNull()
  expect(store.completed.size).toBe(0)
})

it('does not let an in-flight progress merge silently authorize a stale metadata edit', async () => {
  const store = useReadingPlan()
  store.activateUser('a')
  await store.load()
  const merged = { ...remote, version: 4, marked: ['Gen/2', 'Gen/3'] }
  vi.spyOn(api, 'planProgress').mockResolvedValue(merged)
  const save = vi.spyOn(api, 'savePlan').mockRejectedValue(new ApiError(412, { ...merged, message: 'Conflict' }))
  store.markChapterRead('Gen', 3)
  store.toggle()
  await store.sync()
  expect(save).toHaveBeenCalledWith({ enabled: false, startedOn: remote.startedOn }, 3)
  expect(store.enabled).toBe(true)
  expect(store.syncError).toContain('another device')
  expect(store.completed.has('Gen/3')).toBe(true)
})
