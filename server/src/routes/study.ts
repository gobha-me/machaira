import type { FastifyInstance } from 'fastify'
import * as sword from '../sword.js'
import { bookCode, bookInfo } from '../books.js'
import { validSwordModuleName } from '../sword-import.js'
import { parseSearchScope } from '../search-scope.js'

export async function registerStudy(app: FastifyInstance): Promise<void> {
  // Compare a verse (or verse range "lo-hi") across several installed translations.
  app.get<{
    Params: { book: string; chapter: string; verse: string }
    Querystring: { modules?: string }
  }>('/api/compare/:book/:chapter/:verse', async (req, reply) => {
    if (req.query.modules !== undefined && typeof req.query.modules !== 'string') {
      return reply.code(400).send({ error: 'modules must be a single string' })
    }
    const { book } = req.params
    const chapter = Number(req.params.chapter)
    const range = /^(\d+)(?:-(\d+))?$/.exec(req.params.verse)
    const first = Number(range?.[1])
    const last = Number(range?.[2] ?? range?.[1])
    // The native chapter reader accepts a signed 32-bit chapter number.
    if (!/^\d+$/.test(req.params.chapter) || chapter < 1 || chapter > 0x7fffffff ||
        !Number.isSafeInteger(first) || first < 1 || !Number.isSafeInteger(last) || last < 1) {
      return reply.code(400).send({ error: 'Invalid Compare reference' })
    }
    const lo = Math.min(first, last)
    const hi = Math.max(first, last)
    const requested = (req.query.modules ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const translations = await sword.compareRange(book, chapter, lo, hi, requested)
    if (translations === null) {
      return reply.code(409).send({
        error: 'compare-source-unavailable',
        message: 'The source translation is no longer available. Select an installed translation to compare.'
      })
    }
    return { book, bookName: bookInfo(book).name, chapter, verseStart: lo, verseEnd: hi, translations }
  })

  // Reference-only batch for Read and Study notes, in the active chapter's numbering.
  app.post<{ Body: unknown }>('/api/verse-mappings', async (req, reply) => {
    const body = req.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply.code(400).send({ error: 'Invalid chapter mapping request' })
    const { module, book, chapter, modules } = body as Record<string, unknown>
    if (!validSwordModuleName(module) || typeof book !== 'string' || bookCode(book) !== book ||
      typeof chapter !== 'number' || !Number.isSafeInteger(chapter) || chapter < 1 || chapter > 0x7fffffff ||
      !Array.isArray(modules) || modules.length > 128 || !modules.every(validSwordModuleName)) {
      return reply.code(400).send({ error: 'Invalid chapter mapping request' })
    }
    return { mappings: await sword.mapChapterReferences(module, book, chapter, modules) }
  })

  // Strong's lexicon entry (e.g. G2638). Requires the StrongsGreek/StrongsHebrew module.
  app.get<{ Params: { key: string } }>('/api/strongs/:key', async (req, reply) => {
    const result = await sword.lookupStrongs(req.params.key)
    if (result.status === 'missing-module') {
      reply.code(409)
      return {
        error: 'strongs-module-missing',
        message: `Install ${
          result.language === 'greek' ? "Strong's Greek" : "Strong's Hebrew"
        } in the Library to enable word study.`
      }
    }
    if (result.status === 'not-found') {
      reply.code(404)
      return { error: 'not-found', message: result.message }
    }
    return result.entry
  })

  // Real full-text search across one or more installed modules.
  app.get<{ Querystring: { modules?: string; q?: string; type?: string; scope?: string } }>(
    '/api/search',
    async (req, reply) => {
      if (req.query.q !== undefined && typeof req.query.q !== 'string') {
        return reply.code(400).send({ error: 'q must be a single string' })
      }
      if (req.query.modules !== undefined && typeof req.query.modules !== 'string') {
        return reply.code(400).send({ error: 'modules must be a single string' })
      }
      let scope
      try { scope = parseSearchScope(req.query.scope) }
      catch { return reply.code(400).send({ error: 'Invalid search scope' }) }
      const q = (req.query.q ?? '').trim()
      if (!q) return { query: q, results: [] }
      const modules = (req.query.modules ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const searchType = req.query.type === 'word' ? 'multiWord' : 'phrase'
      const results = await sword.searchModules(modules, q, searchType, scope)
      return { query: q, count: results.length, results }
    }
  )
}
