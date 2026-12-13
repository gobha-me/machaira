import type { FastifyInstance } from 'fastify'
import {
  parseReadingCursor, parseUserPreferences, READER_TYPOGRAPHY_FIELDS, dyslexiaPresetValues,
  type ReaderPreferences, type ReadingCursor, type UserPreferences
} from '@machaira/scripture'
import type { MachairaDatabase } from '../database.js'

type PreferencesRoute = { Querystring: { readerTypography?: string } }

export async function registerReaderState(app: FastifyInstance, db: MachairaDatabase): Promise<void> {
  const cursor = db.prepare(`SELECT module_name AS moduleName, book, chapter, updated_at
    FROM reading_cursors WHERE user_id = ?`)
  const preferences = db.prepare('SELECT preferences_json, updated_at FROM user_preferences WHERE user_id = ?')
  const getCursor = (userId: string): ReadingCursor | null => cursor.get(userId) as ReadingCursor | undefined ?? null
  const getPreferences = (userId: string, includeTypography: boolean): UserPreferences | null => {
    const row = preferences.get(userId) as { preferences_json: string; updated_at: number } | undefined
    if (!row) return null
    const snapshot = JSON.parse(row.preferences_json) as Partial<ReaderPreferences>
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
      SELECT json_group_object(key, value)
      FROM json_each(user_preferences.preferences_json)
      WHERE key IN ('lineHeight', 'maxLineWidth', 'verseLayout', 'readerFont', 'browserVoiceURI', 'readingMode')
        AND json_type(excluded.preferences_json, '$.' || key) IS NULL
    )),
    updated_at = excluded.updated_at
    WHERE excluded.updated_at > user_preferences.updated_at`)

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
    const snapshot = incoming.dyslexiaPresetSnapshot === undefined
      ? previous?.dyslexiaPresetSnapshot : incoming.dyslexiaPresetSnapshot
    if (snapshot !== undefined) {
      if (!snapshot) incoming.dyslexiaPresetSnapshot = null
      else {
        const expected = dyslexiaPresetValues(snapshot.theme)
        const font = incoming.readerFont === undefined ? previous?.readerFont ?? null : incoming.readerFont
        const lineHeight = incoming.lineHeight ?? previous?.lineHeight ?? 1.85
        incoming.dyslexiaPresetSnapshot = incoming.theme === expected.theme && incoming.extraSpacing === expected.extraSpacing
          && font === expected.readerFont && lineHeight === expected.lineHeight ? snapshot : null
      }
    }
    savePreferences.run(userId, JSON.stringify(incoming), value.updated_at)
    return getPreferences(userId, includeTypography)
  })
}
