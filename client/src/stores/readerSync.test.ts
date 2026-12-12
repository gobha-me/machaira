// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ReadingCursor, UserPreferences } from '@machaira/scripture'
import { api } from '../services/api'
import { useReader } from './reader'
import { useSettings } from './settings'
import { useLibrary } from './library'
import { pathologicalModule } from '../test/fixtures/moduleInfo'

const cursorKey = (id: string) => `sword.reader.pos.v2:${id}`
const prefsKey = (id: string) => `sword.settings.v1:${id}`
const position: ReadingCursor = { moduleName: 'WEB', book: 'Gen', chapter: 2, updated_at: 100 }
const preferences: UserPreferences = { preferences: { theme: 'ink', defaultModuleName: 'KJV' }, updated_at: 100 }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function prepare() {
  const library = useLibrary()
  library.modules = ['WEB', 'KJV'].map((name) => ({ ...pathologicalModule, name, type: 'BIBLE', kind: 'scripture', installed: true }))
  library.loaded = true
  const settings = useSettings()
  const reader = useReader()
  return { settings, reader }
}

async function login(id: string) {
  const stores = prepare()
  stores.settings.activateUser(id)
  stores.reader.activateUser(id)
  await stores.settings.restore()
  await stores.reader.init()
  return stores
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
  vi.restoreAllMocks()
  localStorage.clear()
  setActivePinia(createPinia())
  vi.spyOn(api, 'readingCursor').mockResolvedValue(null)
  vi.spyOn(api, 'preferences').mockResolvedValue(null)
  vi.spyOn(api, 'saveReadingCursor').mockImplementation(async (value) => value)
  vi.spyOn(api, 'savePreferences').mockImplementation(async (value) => value)
  vi.spyOn(api, 'books').mockResolvedValue([{ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 }])
  vi.spyOn(api, 'chapter').mockImplementation(async (module, book, chapter) => ({ module, book, bookName: 'Genesis', chapter, verses: [] }))
})

afterEach(() => {
  useReader().activateUser(null)
  useSettings().activateUser(null)
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('account reader sync', () => {
  it('persists simple mode per member and never carries it to another account', async () => {
    const { settings } = await login('first')
    expect(settings.simpleMode).toBe(false)
    settings.setSimpleMode(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({
      preferences: expect.objectContaining({ simpleMode: true })
    }))
    await login('second')
    expect(settings.simpleMode).toBe(false)
    settings.setSimpleMode(false)
    settings.activateUser(null)
    expect(settings.simpleMode).toBe(false)
    await login('first')
    expect(settings.simpleMode).toBe(true)
    await login('second')
    expect(settings.simpleMode).toBe(false)
  })

  it('restores cream and soft blue from separate member caches when accounts switch', async () => {
    const { settings } = await login('first')
    settings.setTheme('cream')
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({
      preferences: expect.objectContaining({ theme: 'cream' })
    }))

    await login('second')
    expect(settings.theme).toBe('paper')
    settings.setTheme('softBlue')
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({
      preferences: expect.objectContaining({ theme: 'softBlue' })
    }))

    settings.activateUser(null)
    expect(settings.theme).toBe('paper')
    await login('first')
    expect(settings.theme).toBe('cream')
    await login('second')
    expect(settings.theme).toBe('softBlue')
  })

  it('syncs each member’s selected face, restores it offline, and clears the choice explicitly', async () => {
    const { settings } = await login('first')
    expect(settings.readerFont ?? null).toBeNull()
    settings.setReaderFont('atkinson')
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({
      preferences: expect.objectContaining({ readerFont: 'atkinson' })
    }))
    await login('second')
    expect(settings.readerFont ?? null).toBeNull()
    settings.setReaderFont('opendyslexic')
    await vi.advanceTimersByTimeAsync(1000)
    settings.activateUser(null)
    expect(settings.readerFont ?? null).toBeNull()
    await login('first')
    expect(settings.readerFont).toBe('atkinson')
    await login('second')
    expect(settings.readerFont).toBe('opendyslexic')
    settings.setReaderFont(null)
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({
      preferences: expect.objectContaining({ readerFont: null })
    }))
    await login('first')
    expect(settings.readerFont).toBe('atkinson')
    await login('second')
    expect(settings.readerFont).toBeNull()
  })

  it('applies and restores a per-account dyslexia preset across reload and account switches', async () => {
    const { settings } = await login('first')
    settings.setTheme('softBlue')
    settings.setReaderFont('lexend')
    settings.setLineHeight(1.7)
    const before = { theme: 'softBlue', readerFont: 'lexend', extraSpacing: false, lineHeight: 1.7 }
    settings.setDyslexiaFriendly(true)
    expect(settings.$state).toMatchObject({ theme: 'cream', readerFont: 'atkinson', extraSpacing: true, lineHeight: 2,
      dyslexiaPresetSnapshot: before })
    expect(settings.dyslexiaFriendly).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({
      preferences: expect.objectContaining({ theme: 'cream', readerFont: 'atkinson', extraSpacing: true, lineHeight: 2,
        dyslexiaPresetSnapshot: before })
    }))
    await login('second')
    expect(settings.dyslexiaFriendly).toBe(false)
    expect(settings.$state).toMatchObject({ theme: 'paper', readerFont: null, extraSpacing: false, lineHeight: 1.85 })
    await login('first')
    expect(settings.dyslexiaFriendly).toBe(true)
    settings.setDyslexiaFriendly(false)
    expect(settings.$state).toMatchObject({ ...before, dyslexiaPresetSnapshot: null })
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({
      preferences: expect.objectContaining({ ...before, dyslexiaPresetSnapshot: null })
    }))
    await login('second')
    expect(settings.$state).toMatchObject({ theme: 'paper', readerFont: null, extraSpacing: false, lineHeight: 1.85 })
  })

  it('preserves Ink and turns the preset off on each individual change without restoring old values', async () => {
    const { settings } = await login('reader')
    settings.setTheme('ink')
    for (const [change, expected] of [
      [() => settings.setTheme('softBlue'), { theme: 'softBlue', readerFont: 'atkinson', extraSpacing: true, lineHeight: 2 }],
      [() => settings.setReaderFont('lexend'), { theme: 'ink', readerFont: 'lexend', extraSpacing: true, lineHeight: 2 }],
      [() => settings.toggle('extraSpacing'), { theme: 'ink', readerFont: 'atkinson', extraSpacing: false, lineHeight: 2 }],
      [() => settings.setLineHeight(2.2), { theme: 'ink', readerFont: 'atkinson', extraSpacing: true, lineHeight: 2.2 }]
    ] as const) {
      settings.setTheme('ink')
      settings.setDyslexiaFriendly(true)
      expect(settings.$state).toMatchObject({ theme: 'ink', readerFont: 'atkinson', extraSpacing: true, lineHeight: 2 })
      settings.setReaderFont('atkinson')
      expect(settings.dyslexiaFriendly).toBe(true)
      settings.toggle('showFootnotes')
      expect(settings.dyslexiaFriendly).toBe(true)
      change()
      expect(settings.dyslexiaFriendly).toBe(false)
      expect(settings.$state).toMatchObject({ ...expected, dyslexiaPresetSnapshot: null })
      settings.setDyslexiaFriendly(false)
      expect(settings.$state).toMatchObject(expected)
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({
      preferences: expect.objectContaining({ dyslexiaPresetSnapshot: null, lineHeight: 2.2 })
    }))
  })

  it('acknowledges a preset snapshot from the server without losing a later unrelated edit', async () => {
    vi.mocked(api.preferences).mockResolvedValue({ preferences: {
      theme: 'paper', extraSpacing: false, lineHeight: 1.85, readerFont: null
    }, updated_at: 50 })
    const { settings } = await login('reader')
    const first = deferred<UserPreferences>()
    const second = deferred<UserPreferences>()
    const save = vi.mocked(api.savePreferences).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    vi.setSystemTime(100)
    settings.setDyslexiaFriendly(true)
    await vi.advanceTimersByTimeAsync(1000)
    const applied = save.mock.calls[0][0]
    expect(applied.preferences.dyslexiaPresetSnapshot).toEqual({ theme: 'paper', readerFont: null, extraSpacing: false, lineHeight: 1.85 })
    vi.setSystemTime(200)
    settings.bumpTextScale(0.05)
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenCalledTimes(1)
    first.resolve(JSON.parse(JSON.stringify(applied)) as UserPreferences)
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(2)
    const queued = save.mock.calls[1][0]
    expect(queued.preferences).not.toHaveProperty('dyslexiaPresetSnapshot')
    expect(queued.preferences).not.toHaveProperty('lineHeight')
    expect(queued.preferences).not.toHaveProperty('readerFont')
    expect(queued.preferences.textScale).toBe(1.05)
    second.resolve({ ...queued, preferences: { ...applied.preferences, ...queued.preferences } })
    await vi.advanceTimersByTimeAsync(0)
    expect(settings.dyslexiaFriendly).toBe(true)
    settings.setDyslexiaFriendly(false)
    expect(settings.$state).toMatchObject({ theme: 'paper', readerFont: null, extraSpacing: false, lineHeight: 1.85, textScale: 1.05 })
  })

  it('restores the newest server translation, chapter and settings in a second browser', async () => {
    let remoteCursor: ReadingCursor | null = null
    let remotePreferences: UserPreferences | null = null
    vi.mocked(api.readingCursor).mockImplementation(async () => remoteCursor)
    vi.mocked(api.preferences).mockImplementation(async () => remotePreferences)
    vi.mocked(api.saveReadingCursor).mockImplementation(async (value) => { remoteCursor = value; return value })
    vi.mocked(api.savePreferences).mockImplementation(async (value) => { remotePreferences = value; return value })
    const first = await login('reader')
    first.settings.setTheme('ink')
    first.settings.setDefaultModule('KJV')
    first.settings.toggle('studyPartnerOpen')
    first.settings.bumpTextScale(0.05)
    first.settings.toggle('extraSpacing')
    first.settings.setLineHeight(2.2)
    first.settings.setMaxLineWidth(360)
    first.settings.setVerseLayout('verse-per-line')
    await first.reader.setModule('KJV')
    await first.reader.setChapter(2)
    await vi.advanceTimersByTimeAsync(1000)
    first.reader.activateUser(null)
    first.settings.activateUser(null)
    localStorage.clear()
    setActivePinia(createPinia())
    const second = await login('reader')
    expect([second.reader.moduleName, second.reader.chapter, second.settings.theme, second.settings.defaultModuleName])
      .toEqual(['KJV', 2, 'ink', 'KJV'])
    expect(second.settings.studyPartnerOpen).toBe(true)
    expect(second.settings.$state).toMatchObject({
      lineHeight: 2.2, maxLineWidth: 360, verseLayout: 'verse-per-line', textScale: 1.05, extraSpacing: true
    })
    expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!).updated_at).toBe(remoteCursor!.updated_at)
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.saveReadingCursor).toHaveBeenCalledTimes(1)
    expect(api.savePreferences).toHaveBeenCalledTimes(1)
  })

  it('retains legacy text size and spacing while supplying defaults for new typography choices', async () => {
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { textScale: 1.25, extraSpacing: true }, updated_at: 100 })
    const { settings } = await login('reader')
    expect(settings.$state).toMatchObject({
      lineHeight: 1.85, maxLineWidth: 620, verseLayout: 'paragraph', textScale: 1.25, extraSpacing: true
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).not.toHaveBeenCalled()
  })

  it.each(['offline', 'server failure'])('keeps reading and preferences usable from cache after %s', async (message) => {
    localStorage.setItem(cursorKey('reader'), JSON.stringify(position))
    localStorage.setItem(prefsKey('reader'), JSON.stringify(preferences))
    vi.mocked(api.readingCursor).mockRejectedValue(new Error(message))
    vi.mocked(api.preferences).mockRejectedValue(new Error(message))
    vi.mocked(api.saveReadingCursor).mockRejectedValue(new Error(message))
    vi.mocked(api.savePreferences).mockRejectedValue(new Error(message))
    const { settings, reader } = await login('reader')
    expect([reader.moduleName, reader.chapter, settings.theme]).toEqual(['WEB', 2, 'ink'])
    expect(reader.ready).toBe(true)
    expect(reader.error).toBeNull()
    settings.toggle('followAlong')
    settings.setMaxLineWidth(480)
    await reader.setChapter(3)
    await vi.advanceTimersByTimeAsync(1000)
    expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!).chapter).toBe(3)
    expect(JSON.parse(localStorage.getItem(prefsKey('reader'))!).preferences).toMatchObject({
      followAlong: false, maxLineWidth: 480
    })
    expect(reader.error).toBeNull()
    // A reconnect/login retries the dirty local values, with their original edit timestamps.
    vi.mocked(api.readingCursor).mockResolvedValue(position)
    vi.mocked(api.preferences).mockResolvedValue(preferences)
    vi.mocked(api.saveReadingCursor).mockImplementation(async (value) => value)
    vi.mocked(api.savePreferences).mockImplementation(async (value) => value)
    await Promise.all([reader.restorePosition(), settings.restore()])
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.saveReadingCursor).toHaveBeenLastCalledWith(JSON.parse(localStorage.getItem(cursorKey('reader'))!))
    expect(api.savePreferences).toHaveBeenLastCalledWith(JSON.parse(localStorage.getItem(prefsKey('reader'))!))
  })

  it.each([0, 99, 100])('uses server state over older or tied local cache timestamp %s', async (updated_at) => {
    localStorage.setItem(cursorKey('reader'), JSON.stringify({ ...position, chapter: 3, updated_at }))
    localStorage.setItem(prefsKey('reader'), JSON.stringify({ preferences: { theme: 'paper' }, updated_at }))
    vi.mocked(api.readingCursor).mockResolvedValue(position)
    vi.mocked(api.preferences).mockResolvedValue(preferences)
    const { reader, settings } = await login('reader')
    expect([reader.chapter, settings.theme]).toEqual([2, 'ink'])
    expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!)).toEqual(position)
    expect(JSON.parse(localStorage.getItem(prefsKey('reader'))!)).toEqual(preferences)
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.saveReadingCursor).not.toHaveBeenCalled()
    expect(api.savePreferences).not.toHaveBeenCalled()
  })

  it('keeps edits made during a slow restore when the GET response is older', async () => {
    const old = deferred<UserPreferences | null>()
    const { settings } = await login('reader')
    vi.mocked(api.preferences).mockReturnValueOnce(old.promise)
    const restoring = settings.restore()
    settings.setTheme('ink')
    old.resolve({ preferences: { theme: 'paper' }, updated_at: 100 })
    await restoring
    expect(settings.theme).toBe('ink')
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ preferences: expect.objectContaining({ theme: 'ink' }) }))
  })

  it('keeps newer local edits and debounces rapid changes into one write per resource', async () => {
    localStorage.setItem(cursorKey('reader'), JSON.stringify({ ...position, updated_at: 200 }))
    localStorage.setItem(prefsKey('reader'), JSON.stringify({ ...preferences, updated_at: 200 }))
    vi.mocked(api.readingCursor).mockResolvedValue({ ...position, chapter: 1 })
    vi.mocked(api.preferences).mockResolvedValue({ ...preferences, preferences: { theme: 'paper' } })
    const { reader, settings } = await login('reader')
    expect(reader.chapter).toBe(2)
    expect(settings.theme).toBe('ink')
    await reader.setChapter(3)
    await reader.setChapter(4)
    settings.setTheme('paper')
    settings.toggle('showFootnotes')
    await vi.advanceTimersByTimeAsync(999)
    expect(api.saveReadingCursor).not.toHaveBeenCalled()
    expect(api.savePreferences).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(api.saveReadingCursor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chapter: 4 }))
    expect(api.savePreferences).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ preferences: expect.objectContaining({ theme: 'paper', showFootnotes: false }) }))
  })

  it('accepts newer server state returned for rejected stale PUTs without a save loop', async () => {
    const { reader, settings } = await login('reader')
    const newerCursor = { ...position, chapter: 7, updated_at: 5000 }
    const newerPrefs: UserPreferences = { preferences: { theme: 'ink' }, updated_at: 5000 }
    vi.mocked(api.saveReadingCursor).mockResolvedValue(newerCursor)
    vi.mocked(api.savePreferences).mockResolvedValue(newerPrefs)
    settings.setTheme('paper')
    await vi.advanceTimersByTimeAsync(1000)
    expect([reader.chapter, reader.data?.chapter, settings.theme]).toEqual([7, 7, 'ink'])
    expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!)).toEqual(newerCursor)
    expect(JSON.parse(localStorage.getItem(prefsKey('reader'))!)).toEqual(newerPrefs)
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.saveReadingCursor).toHaveBeenCalledTimes(1)
    expect(api.savePreferences).toHaveBeenCalledTimes(1)
  })

  it('never saves a chapter whose load failed', async () => {
    const { reader } = await login('reader')
    await vi.advanceTimersByTimeAsync(1000)
    vi.mocked(api.chapter).mockRejectedValueOnce(new Error('read failed'))
    await reader.setChapter(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(reader.error).toBe('read failed')
    expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!).chapter).toBe(1)
    expect(api.saveReadingCursor).toHaveBeenCalledTimes(1)
  })

  it.each(['success', 'failure'])('keeps explicit navigation ahead of a pending reconnect cursor (%s)', async (outcome) => {
    const { reader } = await login('reader')
    await vi.advanceTimersByTimeAsync(1000)
    vi.mocked(api.saveReadingCursor).mockClear()
    const remote = deferred<ReadingCursor>()
    const pendingChapter = deferred<Awaited<ReturnType<typeof api.chapter>>>()
    vi.mocked(api.readingCursor).mockReturnValueOnce(remote.promise)
    const restoring = reader.restorePosition()
    vi.mocked(api.chapter).mockClear()
    vi.mocked(api.chapter).mockReturnValueOnce(pendingChapter.promise)
    const navigating = reader.setChapter(3)

    remote.resolve({ ...position, chapter: 2, updated_at: 1500 })
    await restoring
    await vi.advanceTimersByTimeAsync(0)
    expect(reader.chapter).toBe(3)
    expect(api.chapter).toHaveBeenCalledExactlyOnceWith('WEB', 'Gen', 3)
    expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!).chapter).toBe(1)
    expect(api.saveReadingCursor).not.toHaveBeenCalled()

    if (outcome === 'success') {
      pendingChapter.resolve({ module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 3, verses: [] })
    } else {
      pendingChapter.reject(new Error('read failed'))
    }
    await navigating
    await vi.advanceTimersByTimeAsync(1000)
    if (outcome === 'success') {
      expect(reader.data?.chapter).toBe(3)
      expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!).chapter).toBe(3)
      expect(api.saveReadingCursor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chapter: 3 }))
    } else {
      expect(reader.error).toBe('read failed')
      expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!).chapter).toBe(1)
      expect(api.saveReadingCursor).not.toHaveBeenCalled()
    }
  })

  it('still restores a newer remote cursor while the reader is idle', async () => {
    const { reader } = await login('reader')
    await vi.advanceTimersByTimeAsync(1000)
    vi.mocked(api.saveReadingCursor).mockClear()
    const remote = { ...position, updated_at: 1500 }
    vi.mocked(api.readingCursor).mockResolvedValueOnce(remote)
    await reader.restorePosition()
    await vi.advanceTimersByTimeAsync(1000)
    expect(reader.data?.chapter).toBe(2)
    expect(JSON.parse(localStorage.getItem(cursorKey('reader'))!)).toEqual(remote)
    expect(api.saveReadingCursor).not.toHaveBeenCalled()
  })

  it('ignores a reconnect response from an account that is no longer active', async () => {
    const { reader } = await login('reader')
    await vi.advanceTimersByTimeAsync(1000)
    const remote = deferred<ReadingCursor>()
    vi.mocked(api.readingCursor).mockReturnValueOnce(remote.promise)
    const restoring = reader.restorePosition()
    await login('other')
    const previousCursor = localStorage.getItem(cursorKey('reader'))
    const currentCursor = localStorage.getItem(cursorKey('other'))
    remote.resolve({ ...position, updated_at: 3000 })
    await restoring
    await vi.advanceTimersByTimeAsync(0)
    expect(reader.activeUserId).toBe('other')
    expect(reader.data?.chapter).toBe(1)
    expect(localStorage.getItem(cursorKey('reader'))).toBe(previousCursor)
    expect(localStorage.getItem(cursorKey('other'))).toBe(currentCursor)
  })

  it('migrates legacy global settings to only the first account and lets existing server preferences win', async () => {
    localStorage.setItem('sword.settings.v1', JSON.stringify({ theme: 'ink', defaultModuleName: 'KJV', unknown: 'drop' }))
    const { settings } = await login('first')
    expect(settings.theme).toBe('ink')
    expect(localStorage.getItem('sword.settings.v1')).toBeNull()
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenLastCalledWith({ preferences: { theme: 'ink', defaultModuleName: 'KJV' }, updated_at: 0 })
    await login('second')
    expect(settings.theme).toBe('paper')
    expect(settings.defaultModuleName).toBeNull()
    expect(localStorage.getItem(prefsKey('second'))).toBeNull()
    await login('first')
    expect(settings.theme).toBe('ink')
    // A legacy value must also be consumed if the first account already has server settings.
    localStorage.clear()
    localStorage.setItem('sword.settings.v1', '{"theme":"ink"}')
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { theme: 'paper' }, updated_at: 10 })
    await login('server-user')
    expect(settings.theme).toBe('paper')
    expect(localStorage.getItem('sword.settings.v1')).toBeNull()
  })

  it('cancels queued writes when accounts change and resets settings on logout', async () => {
    const { reader, settings } = await login('first')
    settings.setTheme('ink')
    await reader.setChapter(2)
    await login('second')
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).not.toHaveBeenCalled()
    expect(api.saveReadingCursor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chapter: 1 }))
    expect(settings.theme).toBe('paper')
    settings.setTheme('ink')
    reader.activateUser(null)
    settings.activateUser(null)
    await vi.advanceTimersByTimeAsync(1000)
    expect(settings.theme).toBe('paper')
    expect(api.savePreferences).not.toHaveBeenCalled()
  })

  it.each(['GET', 'PUT'] as const)('ignores delayed %s results after switching away and back to the same user', async (method) => {
    const oldCursor = deferred<ReadingCursor | null>()
    const oldPrefs = deferred<UserPreferences | null>()
    const stores = prepare()
    stores.settings.activateUser('first')
    stores.reader.activateUser('first')
    let pending: Promise<unknown>
    if (method === 'GET') {
      vi.mocked(api.readingCursor).mockReturnValueOnce(oldCursor.promise)
      vi.mocked(api.preferences).mockReturnValueOnce(oldPrefs.promise)
      pending = Promise.all([stores.reader.init(), stores.settings.restore()])
    } else {
      await stores.reader.init()
      stores.settings.setTheme('ink')
      // PUTs cannot return null; only the non-null values below resolve these promises.
      vi.mocked(api.saveReadingCursor).mockImplementationOnce(async () => (await oldCursor.promise)!)
      vi.mocked(api.savePreferences).mockImplementationOnce(async () => (await oldPrefs.promise)!)
      await vi.advanceTimersByTimeAsync(1000)
      pending = Promise.resolve()
    }
    await login('second')
    const { reader, settings } = await login('first')
    const beforeCursor = localStorage.getItem(cursorKey('first'))
    const beforePrefs = localStorage.getItem(prefsKey('first'))
    oldCursor.resolve({ ...position, chapter: 9, updated_at: 9000 })
    oldPrefs.resolve({ ...preferences, updated_at: 9000 })
    await pending
    await vi.advanceTimersByTimeAsync(0)
    expect(reader.chapter).toBe(1)
    expect(settings.theme).toBe(method === 'PUT' ? 'ink' : 'paper')
    expect(localStorage.getItem(cursorKey('first'))).toBe(beforeCursor)
    expect(localStorage.getItem(prefsKey('first'))).toBe(beforePrefs)
  })

  it('does not roll back a new edit when an older save completes', async () => {
    const old = deferred<UserPreferences>()
    const { settings } = await login('reader')
    vi.mocked(api.savePreferences).mockReturnValueOnce(old.promise)
    settings.setTheme('ink')
    await vi.advanceTimersByTimeAsync(1000)
    const submitted = vi.mocked(api.savePreferences).mock.calls[0][0]
    settings.setTheme('paper')
    old.resolve(submitted)
    await vi.advanceTimersByTimeAsync(0)
    expect(settings.theme).toBe('paper')
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.savePreferences).toHaveBeenCalledTimes(2)
    expect(JSON.parse(localStorage.getItem(prefsKey('reader'))!).preferences.theme).toBe('paper')
  })

  it('carries unconfirmed typography into the next save after an unrelated server revision', async () => {
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { theme: 'paper', lineHeight: 1.85 }, updated_at: 50 })
    const { settings } = await login('reader')
    const firstSave = deferred<UserPreferences>()
    const savePreferences = vi.mocked(api.savePreferences).mockReturnValueOnce(firstSave.promise)

    vi.setSystemTime(100)
    settings.setLineHeight(2.2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(savePreferences).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      preferences: expect.objectContaining({ lineHeight: 2.2 }), updated_at: 100
    }))

    vi.setSystemTime(200)
    settings.setMaxLineWidth(480)
    await vi.advanceTimersByTimeAsync(1000)
    expect(savePreferences).toHaveBeenCalledTimes(1)

    // The server kept its earlier line height when an unrelated write won at revision 150.
    firstSave.resolve({ preferences: { theme: 'ink', lineHeight: 1.85 }, updated_at: 150 })
    await vi.advanceTimersByTimeAsync(0)
    expect(savePreferences).toHaveBeenCalledTimes(2)
    expect(savePreferences).toHaveBeenNthCalledWith(2, expect.objectContaining({
      preferences: expect.objectContaining({ lineHeight: 2.2, maxLineWidth: 480 }), updated_at: 200
    }))
    expect(settings.$state).toMatchObject({ lineHeight: 2.2, maxLineWidth: 480 })
  })

  it('removes confirmed typography from the queued patch without dropping newer edits', async () => {
    vi.mocked(api.preferences).mockResolvedValue({
      preferences: { lineHeight: 1.85, maxLineWidth: 620 }, updated_at: 50
    })
    const { settings } = await login('reader')
    const firstSave = deferred<UserPreferences>()
    const secondSave = deferred<UserPreferences>()
    const savePreferences = vi.mocked(api.savePreferences)
      .mockReturnValueOnce(firstSave.promise)
      .mockReturnValueOnce(secondSave.promise)

    vi.setSystemTime(100)
    settings.setLineHeight(2.2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(savePreferences).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      preferences: expect.objectContaining({ lineHeight: 2.2 }), updated_at: 100
    }))

    vi.setSystemTime(200)
    settings.setMaxLineWidth(480)
    await vi.advanceTimersByTimeAsync(1000)
    expect(savePreferences).toHaveBeenCalledTimes(1)

    // The earlier patch was accepted at its submitted revision, but width was edited meanwhile.
    firstSave.resolve({ preferences: { lineHeight: 2.2, maxLineWidth: 620 }, updated_at: 100 })
    await vi.advanceTimersByTimeAsync(0)
    expect(savePreferences).toHaveBeenCalledTimes(2)
    const queued = savePreferences.mock.calls[1][0]
    expect(queued.updated_at).toBe(200)
    expect(queued.preferences.maxLineWidth).toBe(480)
    expect(queued.preferences).not.toHaveProperty('lineHeight')
    const cached = JSON.parse(localStorage.getItem(prefsKey('reader'))!)
    expect(cached.preferences).toMatchObject({ lineHeight: 2.2, maxLineWidth: 480 })
    expect(Object.keys(cached.preferences.pendingTypography)).toEqual(['maxLineWidth'])

    secondSave.resolve({ preferences: { lineHeight: 2.2, maxLineWidth: 480 }, updated_at: 200 })
    await vi.advanceTimersByTimeAsync(0)
    expect(settings.$state).toMatchObject({ lineHeight: 2.2, maxLineWidth: 480 })
    expect(JSON.parse(localStorage.getItem(prefsKey('reader'))!).preferences).not.toHaveProperty('pendingTypography')
  })

  it('restores a queued reading mode after reload and omits it after acknowledgment', async () => {
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { readingMode: 'scroll' }, updated_at: 50 })
    const first = await login('reader')
    expect(first.settings.effectiveReadingMode).toBe('scroll')

    first.settings.setReadingMode('pages')
    expect(first.settings.effectiveReadingMode).toBe('pages')
    const cached = JSON.parse(localStorage.getItem(prefsKey('reader'))!)
    expect(cached.preferences).toMatchObject({
      readingMode: 'pages', pendingTypography: { readingMode: 51 }
    })
    expect(api.savePreferences).not.toHaveBeenCalled()

    first.settings.activateUser(null)
    setActivePinia(createPinia())
    const { settings } = await login('reader')
    expect(settings.effectiveReadingMode).toBe('pages')
    await vi.advanceTimersByTimeAsync(1000)
    const save = vi.mocked(api.savePreferences)
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      preferences: expect.objectContaining({ readingMode: 'pages' }), updated_at: cached.updated_at
    }))
    expect(JSON.parse(localStorage.getItem(prefsKey('reader'))!).preferences).not.toHaveProperty('pendingTypography')

    save.mockImplementationOnce(async value => ({
      ...value, preferences: { ...value.preferences, readingMode: 'scroll' }
    }))
    settings.setTheme('cream')
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1][0].preferences).toHaveProperty('theme', 'cream')
    expect(save.mock.calls[1][0].preferences).not.toHaveProperty('readingMode')
    expect(settings.effectiveReadingMode).toBe('scroll')
  })

  it('keeps a rejected typography save queued for retry on restore', async () => {
    vi.mocked(api.preferences).mockResolvedValue({ preferences: { maxLineWidth: 620 }, updated_at: 50 })
    const { settings } = await login('reader')
    const savePreferences = vi.mocked(api.savePreferences).mockRejectedValueOnce(new Error('offline'))

    vi.setSystemTime(100)
    settings.setMaxLineWidth(480)
    await vi.advanceTimersByTimeAsync(1000)
    expect(savePreferences).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      preferences: expect.objectContaining({ maxLineWidth: 480 }), updated_at: 100
    }))
    expect(settings.maxLineWidth).toBe(480)

    await settings.restore()
    await vi.advanceTimersByTimeAsync(1000)
    expect(savePreferences).toHaveBeenCalledTimes(2)
    expect(savePreferences).toHaveBeenNthCalledWith(2, savePreferences.mock.calls[0][0])
    expect(settings.maxLineWidth).toBe(480)
  })

  it('uses defaults for corrupt caches and keeps reading when browser storage is blocked', async () => {
    localStorage.setItem(cursorKey('reader'), '{invalid')
    localStorage.setItem(prefsKey('reader'), '{"preferences":{"theme":false},"updated_at":20}')
    let stores = await login('reader')
    expect([stores.reader.chapter, stores.settings.theme]).toEqual([1, 'paper'])
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked') })
    stores = await login('blocked')
    stores.settings.setTheme('ink')
    await stores.reader.setChapter(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(stores.reader.error).toBeNull()
    expect(stores.reader.chapter).toBe(2)
    expect(api.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ preferences: expect.objectContaining({ theme: 'ink' }) }))
  })
})
