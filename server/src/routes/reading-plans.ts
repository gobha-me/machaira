import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  isPlanChapterKey, TOTAL_CHAPTERS, validPlanDate, type MemberPlan, type ProgressOperation
} from '@machaira/scripture'
import type { MachairaDatabase } from '../database.js'

const root = '/api/me/reading-plans'
const planId = 'bible-year'

// Keep the reset generation in the high bits of the opaque version. This lets
// progress from before a metadata edit merge without storing a reset history.
// Arithmetic keeps all 53 safe integer bits (JS bitwise operators truncate to 32).
const resetStride = 2 ** 26
function resetGeneration(version: number): number {
  return Math.floor(version / resetStride)
}
type PlanRequest = FastifyRequest<{ Params: { planId: string } }>
type Progress = { marked: string[]; unmarked: Record<string, number> }
type Plan = MemberPlan & Pick<Progress, 'unmarked'>

function fields(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function chapters(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= TOTAL_CHAPTERS && value.every(isPlanChapterKey)
}

function operation(value: unknown): value is ProgressOperation {
  return fields(value, 'op', 'keys') && (value.op === 'mark' || value.op === 'unmark')
    && chapters(value.keys) && value.keys.length > 0
}

function invalid(reply: FastifyReply) {
  return reply.code(400).send({ error: 'Invalid reading plan' })
}

function respond(reply: FastifyReply, plan: Plan) {
  const { unmarked: _unmarked, ...result } = plan
  return reply.header('ETag', String(plan.version)).send(result)
}

function matches(request: FastifyRequest, plan: Plan) {
  const tag = request.headers['if-match']
  return tag === String(plan.version) || tag === `"${plan.version}"`
}

export async function registerReadingPlans(app: FastifyInstance, db: MachairaDatabase): Promise<void> {
  const select = db.prepare('SELECT * FROM reading_plans WHERE user_id = ? AND plan_id = ?')
  const upsert = db.prepare(`INSERT INTO reading_plans
    (user_id, plan_id, enabled, started_on, progress_json, updated_at, version)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, plan_id) DO UPDATE SET
    enabled = excluded.enabled, started_on = excluded.started_on, progress_json = excluded.progress_json,
    updated_at = excluded.updated_at, version = excluded.version`)

  function read(userId: string): Plan | null {
    const row = select.get(userId, planId) as {
      enabled: number; started_on: string | null; progress_json: string; updated_at: number; version: number
    } | undefined
    if (!row) return null
    const data: unknown = JSON.parse(row.progress_json)
    if (!fields(data, 'marked', 'unmarked') || !chapters(data.marked)
      || !data.unmarked || typeof data.unmarked !== 'object' || Array.isArray(data.unmarked)) {
      throw new Error('Invalid stored plan')
    }
    const marked = new Set(data.marked)
    for (const [key, version] of Object.entries(data.unmarked)) {
      if (!isPlanChapterKey(key) || marked.has(key) || !Number.isSafeInteger(version) || version < 1) {
        throw new Error('Invalid stored progress')
      }
    }
    return { planId, enabled: !!row.enabled, startedOn: row.started_on, updatedAt: row.updated_at,
      version: row.version, marked: [...marked], unmarked: data.unmarked as Record<string, number> }
  }

  function save(userId: string, reply: FastifyReply, plan: Plan) {
    plan.updatedAt = Date.now()
    const progress = JSON.stringify({ marked: plan.marked, unmarked: plan.unmarked })
    upsert.run(userId, planId, Number(plan.enabled), plan.startedOn, progress, plan.updatedAt, plan.version)
    return respond(reply, plan)
  }

  // The read, merge and upsert are synchronous on the single SQLite connection.
  const options = {
    bodyLimit: 32 * 1024,
    errorHandler(error: Error & { code?: string }, _request: FastifyRequest, reply: FastifyReply) {
      if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return invalid(reply)
      throw error
    }
  }
  const scoped = {
    ...options,
    async preHandler(request: PlanRequest, reply: FastifyReply) {
      if (request.params.planId !== planId) return reply.code(404).send({ error: 'Unknown plan' })
    }
  }
  app.get(root, async (request, reply) => {
    const plan = read(request.authUser!.id)
    return plan ? respond(reply, plan) : null
  })
  app.put<{ Params: { planId: string } }>(root + '/:planId', scoped, async (request, reply) => {
    const body = request.body
    if (!fields(body, 'enabled', 'startedOn') || typeof body.enabled !== 'boolean' || !validPlanDate(body.startedOn)) return invalid(reply)
    const id = request.authUser!.id
    const current = read(id)
    if (current && !matches(request, current)) return respond(reply.code(412), current)
    if (!current && request.headers['if-match']) return reply.code(412).send(null)
    return save(id, reply, { planId, enabled: body.enabled, startedOn: body.startedOn,
      version: (current?.version ?? 0) + 1, marked: current?.marked ?? [], unmarked: current?.unmarked ?? {}, updatedAt: 0 })
  })
  app.post<{ Params: { planId: string } }>(root + '/:planId/progress', scoped, async (request, reply) => {
    const body = request.body
    if (!fields(body, 'version', 'ops') || typeof body.version !== 'number' || !Number.isSafeInteger(body.version)
      || body.version < 1 || !Array.isArray(body.ops) || !body.ops.length || !body.ops.every(operation)) return invalid(reply)
    const id = request.authUser!.id
    const plan = read(id)
    if (!plan) return reply.code(404).send({ error: 'Plan not started' })
    if (body.version > plan.version || resetGeneration(body.version) !== resetGeneration(plan.version)) {
      return respond(reply.code(412), plan)
    }
    const marked = new Set(plan.marked)
    for (const { op, keys } of body.ops) {
      for (const key of keys) {
        if (op === 'mark') {
          marked.add(key)
          delete plan.unmarked[key]
        } else {
          marked.delete(key)
          plan.unmarked[key] = plan.version
        }
      }
    }
    plan.marked = [...marked]
    return save(id, reply, plan)
  })
  app.post<{ Params: { planId: string } }>(root + '/:planId/reset', scoped, async (request, reply) => {
    const body = request.body ?? {}
    if (!fields(body) && !(fields(body, 'today') && typeof body.today === 'string' && validPlanDate(body.today))) return invalid(reply)
    const id = request.authUser!.id
    const plan = read(id)
    if (!plan) return reply.code(404).send({ error: 'Plan not started' })
    if (!matches(request, plan)) return respond(reply.code(412), plan)
    const today = 'today' in body ? String(body.today) : new Date().toISOString().slice(0, 10)
    const version = (resetGeneration(plan.version) + 1) * resetStride
    return save(id, reply, { ...plan, version, startedOn: plan.enabled ? today : null, marked: [], unmarked: {} })
  })
  app.post(root + '/import', options, async (request, reply) => {
    const body = request.body
    if (!fields(body, 'enabled', 'startDate', 'completed') || typeof body.enabled !== 'boolean'
      || !validPlanDate(body.startDate) || !chapters(body.completed)) return invalid(reply)
    const id = request.authUser!.id
    const current = read(id)
    const plan = current ?? { planId, enabled: body.enabled, startedOn: body.startDate, version: 1,
      updatedAt: 0, marked: [], unmarked: {} }
    const marked = new Set(plan.marked)
    for (const key of body.completed) {
      if (!Object.hasOwn(plan.unmarked, key)) marked.add(key)
    }
    if (current && marked.size === current.marked.length) return respond(reply, current)
    plan.marked = [...marked]
    return save(id, reply, plan)
  })
}
