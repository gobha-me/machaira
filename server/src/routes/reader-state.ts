import type { FastifyInstance } from 'fastify'
import {
  parseReadingCursor, parseUserPreferences, READER_TYPOGRAPHY_FIELDS, dyslexiaPresetValues,
  type ReaderPreferences, type ReadingCursor, type UserPreferences
} from '@machaira/scripture'
import type { MachairaDatabase } from '../database.js'

type PreferencesRoute = { Querystring: { readerTypography?: string } }

function parsePreferencesPatch(body: unknown): UserPreferences | string {
  if (!body || typeof body !== 'object' || !('set' in body) || !('at' in body) || Object.keys(body).length !== 2) {
    return 'Expected exactly "set" and "at"'
  }
  if (!body.set || typeof body.set !== 'object' || Array.isArray(body.set) || !Object.keys(body.set).length) {
    return '"set" must be a nonempty preferences object'
  }
  const value = parseUserPreferences({ preferences: body.set, updated_at: body.at })
  if (!value) return 'Invalid preference value or millisecond timestamp "at"'
  // PUT drops unknown keys. PATCH must reject the entire edit if any were dropped.
  if (Object.keys(body.set).some(key => !Object.hasOwn(value.preferences, key))) return 'Unknown preference key in "set"'
  return value
}

function presetMatches(incoming: Partial<ReaderPreferences>, previous?: Partial<ReaderPreferences>): boolean {
  const snapshot = incoming.dyslexiaPresetSnapshot
  if (!snapshot) return false
  const expected = dyslexiaPresetValues(snapshot.theme)
  const font = incoming.readerFont === undefined ? previous?.readerFont ?? null : incoming.readerFont
  const lineHeight = incoming.lineHeight ?? previous?.lineHeight ?? 1.85
  return incoming.theme === expected.theme && incoming.extraSpacing === expected.extraSpacing
    && font === expected.readerFont && lineHeight === expected.lineHeight
}

export async function registerReaderState(app: FastifyInstance, db: MachairaDatabase): Promise<void> {
  const cursor = db.prepare(`SELECT module_name AS moduleName, book, chapter, updated_at
    FROM reading_cursors WHERE user_id = ?`)
  // TTS can create a row before reader preferences have ever been saved.
  const ttsOnly = `user_preferences.updated_at = 0
    AND json_type(user_preferences.preferences_json, '$.ttsPreferences') IS NOT NULL
    AND json_remove(user_preferences.preferences_json, '$.ttsPreferences') = '{}'`
  const preferences = db.prepare(`SELECT preferences_json, updated_at FROM user_preferences
    WHERE user_id = ? AND NOT (${ttsOnly})`)
  const getCursor = (userId: string): ReadingCursor | null => cursor.get(userId) as ReadingCursor | undefined ?? null
  const getPreferences = (userId: string, includeTypography: boolean): UserPreferences | null => {
    const row = preferences.get(userId) as { preferences_json: string; updated_at: number } | undefined
    if (!row) return null
    const { ttsPreferences: _ttsPreferences, ...snapshot } = JSON.parse(row.preferences_json) as
      Partial<ReaderPreferences> & { ttsPreferences?: unknown }
    if (!includeTypography) {
      for (const field of READER_TYPOGRAPHY_FIELDS) delete snapshot[field]
    }
    return { preferences: snapshot, updated_at: row.updated_at }
  }
  const saveCursor = db.prepare(`INSERT INTO reading_cursors (user_id, module_name, book, chapter, updated_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
    module_name = excluded.module_name, book = excluded.book, chapter = excluded.chapter, updated_at = excluded.updated_at
    WHERE excluded.updated_at > reading_cursors.updated_at`)
  // Preserve optional display and voice preferences when a client omits them.
  const savePreferences = db.prepare(`INSERT INTO user_preferences (user_id, preferences_json, updated_at)
    VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
    preferences_json = json_patch(excluded.preferences_json, (
      SELECT json_group_object(key, CASE WHEN type = 'object' THEN json(value) ELSE value END)
      FROM json_each(user_preferences.preferences_json)
      WHERE key IN ('lineHeight', 'maxLineWidth', 'verseLayout', 'readerFont', 'browserVoiceURI', 'readingMode', 'ttsPreferences')
        AND json_type(excluded.preferences_json, '$.' || key) IS NULL
    )),
    updated_at = excluded.updated_at
    WHERE excluded.updated_at > user_preferences.updated_at OR (${ttsOnly})`)

  // json_set preserves explicit JSON nulls. Ignore stale PATCHes and let the later request win ties.
  const setPreference = db.prepare(`INSERT INTO user_preferences (user_id, preferences_json, updated_at)
    VALUES (@userId, json_object(@key, json(@value)), @at) ON CONFLICT(user_id) DO UPDATE SET
    preferences_json = json_set(user_preferences.preferences_json, '$.' || @key, json(@value)),
    updated_at = excluded.updated_at
    WHERE excluded.updated_at >= user_preferences.updated_at`)
  const patchPreferences = db.transaction((userId: string, { preferences: set, updated_at: at }: UserPreferences) => {
    for (const [key, value] of Object.entries(set)) {
      setPreference.run({ userId, key, value: JSON.stringify(value), at })
    }
    const result = getPreferences(userId, true)!
    if (at < result.updated_at) return result
    const touchesPreset = ['theme', 'extraSpacing', 'readerFont', 'lineHeight', 'dyslexiaPresetSnapshot']
      .some(key => Object.hasOwn(set, key))
    if (touchesPreset && result.preferences.dyslexiaPresetSnapshot && !presetMatches(result.preferences)) {
      setPreference.run({ userId, key: 'dyslexiaPresetSnapshot', value: 'null', at })
      result.preferences.dyslexiaPresetSnapshot = null
    }
    return result
  })

  app.get('/api/me/reading-cursor', async (request) => getCursor(request.authUser!.id))
  // Legacy clients echo the entire response on their next edit.
  app.get<PreferencesRoute>('/api/me/preferences', async (request) =>
    getPreferences(request.authUser!.id, request.query.readerTypography === '1'))
  app.put('/api/me/reading-cursor', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const value = parseReadingCursor(request.body)
    if (!value) return reply.code(400).send({ error: 'Invalid reading cursor' })
    const userId = request.authUser!.id
    saveCursor.run(userId, value.moduleName, value.book, value.chapter, value.updated_at)
    return getCursor(userId)
  })
  app.put<PreferencesRoute>('/api/me/preferences', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const includeTypography = request.query.readerTypography === '1'
    const value = parseUserPreferences(request.body, includeTypography)
    if (!value) return reply.code(400).send({ error: 'Invalid preferences' })
    const userId = request.authUser!.id
    // Older clients omit the snapshot. Preserve it on compatible writes, but
    // dismiss it if any controlled preference changed, even from an older app.
    const previous = getPreferences(userId, true)?.preferences
    const incoming = value.preferences
    // An older client that omits the new preference must not turn Simple mode off.
    if (incoming.simpleMode === undefined && previous?.simpleMode !== undefined) incoming.simpleMode = previous.simpleMode
    if (incoming.tapWordForTools === undefined && previous?.tapWordForTools !== undefined) {
      incoming.tapWordForTools = previous.tapWordForTools
    }
    if (incoming.dyslexiaPresetSnapshot === undefined && previous?.dyslexiaPresetSnapshot !== undefined) {
      incoming.dyslexiaPresetSnapshot = previous.dyslexiaPresetSnapshot
    }
    if (incoming.dyslexiaPresetSnapshot && !presetMatches(incoming, previous)) incoming.dyslexiaPresetSnapshot = null
    savePreferences.run(userId, JSON.stringify(incoming), value.updated_at)
    return getPreferences(userId, includeTypography)
  })
  app.patch('/api/me/preferences', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const value = parsePreferencesPatch(request.body)
    if (typeof value === 'string') return reply.code(400).send({ error: value })
    return patchPreferences(request.authUser!.id, value)
  })
}
