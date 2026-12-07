import type { Note } from './api'

function key(userId: string): string {
  return `machaira:note-drafts:${encodeURIComponent(userId)}`
}

function draftKey(userId: string, id: string): string {
  return `${key(userId)}:${encodeURIComponent(id)}`
}

function isNote(value: unknown): value is Note {
  if (!value || typeof value !== 'object') return false
  const note = value as Record<string, unknown>
  return typeof note.id === 'string' && note.id.length > 0
    && typeof note.title === 'string' && typeof note.body === 'string'
    && Array.isArray(note.tags) && note.tags.every((tag) => typeof tag === 'string')
    && Array.isArray(note.refs) && note.refs.every((ref) => typeof ref === 'string')
    && typeof note.createdAt === 'number' && Number.isFinite(note.createdAt)
    && typeof note.updatedAt === 'number' && Number.isFinite(note.updatedAt)
}

function readLegacyDrafts(userId: string): Note[] {
  const stored = localStorage.getItem(key(userId))
  if (stored === null) return []
  const drafts: unknown = JSON.parse(stored)
  if (!Array.isArray(drafts) || !drafts.every(isNote)) {
    throw new Error('Invalid stored note drafts')
  }
  return drafts
}

function readDraft(storageKey: string): Note | null {
  const stored = localStorage.getItem(storageKey)
  if (stored === null) return null
  const note: unknown = JSON.parse(stored)
  if (!isNote(note)) throw new Error('Invalid stored note draft')
  return note
}

export function readNoteDrafts(userId: string): Note[] {
  // Old arrays remain readable; each new draft has its own key so independent tabs editing
  // different notes never perform read/modify/write on the same recovery record.
  const drafts = new Map(readLegacyDrafts(userId).map((note) => [note.id, note]))
  const prefix = `${key(userId)}:`
  for (let index = 0; index < localStorage.length; index += 1) {
    const storageKey = localStorage.key(index)
    if (!storageKey?.startsWith(prefix)) continue
    const note = readDraft(storageKey)
    if (!note) continue
    if (storageKey !== draftKey(userId, note.id)) throw new Error('Invalid stored note draft key')
    drafts.set(note.id, note)
  }
  return [...drafts.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

export function writeNoteDraft(userId: string, note: Note, retry = false): void {
  const storageKey = draftKey(userId, note.id)
  if (retry) {
    const stored = readDraft(storageKey)
    if (stored && stored.updatedAt >= note.updatedAt && !sameRevision(stored, note)) return
  }
  localStorage.setItem(storageKey, JSON.stringify(note))
}

function sameRevision(a: Note, b: Note): boolean {
  return a.id === b.id && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt &&
    a.title === b.title && a.body === b.body && JSON.stringify(a.tags) === JSON.stringify(b.tags) &&
    JSON.stringify(a.refs) === JSON.stringify(b.refs)
}

export function clearNoteDraft(userId: string, acknowledged: Note): void {
  const storageKey = draftKey(userId, acknowledged.id)
  const stored = readDraft(storageKey)
  // Another tab may already have written a different revision of this note.
  if (stored && !sameRevision(stored, acknowledged)) return
  const legacy = readLegacyDrafts(userId)
  const remaining = legacy.filter((note) => note.id !== acknowledged.id ||
    !(sameRevision(note, acknowledged) || (stored !== null && note.updatedAt <= acknowledged.updatedAt)))
  if (remaining.length !== legacy.length) {
    if (remaining.length) localStorage.setItem(key(userId), JSON.stringify(remaining))
    else localStorage.removeItem(key(userId))
  }
  if (stored && sameRevision(stored, acknowledged)) localStorage.removeItem(storageKey)
}
