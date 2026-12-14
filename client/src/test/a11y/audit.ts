import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { FAILING_TAGS, BEST_PRACTICE_TAG, FAILING_BEST_PRACTICE_RULES, AAA_TAG } from './rules'

export interface Scope { screen: string; theme: string; viewport: number; readerFont?: string }
export interface BaselineScope extends Omit<Scope, 'readerFont'> { maxNodes: number }
export interface BaselineEntry {
  rule: string; node: string; reason: string; issue: string
  scopes: BaselineScope[]
}

// Reviewed scope ceilings: entries may disappear, and their coverage may shrink,
// but cannot be repurposed to excuse other screens, controls, or themes.
// The original #324 green CI artifact (run 47515813488, axe-summary.json)
// records these node-count ceilings. #321 was retired with its old screen.
const approved = new Map<number, readonly [string, string, readonly string[], number | Readonly<Record<string, number>>]>([
  [314, ['label-content-name-mismatch', '#reader-translation-picker .trans-item', ['translation picker'], 1]],
  [315, ['region', '.passage-actions', ['passage actions'], 1]],
  [316, ['button-name', 'button.toggle[role="switch"]', ['settings'], 7]],
  [317, ['landmark-unique', '.app-main', ['library'], 1]],
  [318, ['page-has-heading-one', 'html', ['journal'], 1]],
  [319, ['color-contrast', '#study-partner :is(#study-partner-title, .dn-title)', ['study partner'], 2]],
  [320, ['color-contrast', '.drawer :is(#library-details-title, p:not([class]), dd, .coverage > span)', ['library available details', 'library installed details'], { 'library available details': 9, 'library installed details': 8 }]],
  [322, ['color-contrast', '.item .tagchip', ['journal'], 1]],
  [323, ['color-contrast', '.source-card .installed', ['library'], 2]],
  // #313 adds the actual dense 66-book axis at both widths; #442 tracks the design decision.
  [442, ['target-size', 'button.axis-node', ['map diagram', 'map similarity'], 66]]
] as const)

function validScopes(entry: BaselineEntry, id: number, screens: readonly string[],
  ceiling: number | Readonly<Record<string, number>>): boolean {
  if (!Array.isArray(entry.scopes) || entry.scopes.length === 0) return false
  const seen = new Set<string>()
  const themes = id < 319 || id === 442 ? ['paper', 'ink', 'cream', 'softBlue'] : ['ink']
  const viewports = id === 319 ? [320] : id === 323 ? [1280] : [320, 1280]
  for (const scope of entry.scopes) {
    if (!scope) return false
    const zoomAxis = id === 442 && scope.theme === 'paper' && scope.screen === 'map similarity' && scope.viewport === 640
    if (!screens.includes(scope.screen) || !themes.includes(scope.theme)
      || (!zoomAxis && !viewports.includes(scope.viewport)) || 'readerFont' in scope
      || !Number.isInteger(scope.maxNodes) || scope.maxNodes <= 0
      || scope.maxNodes > (typeof ceiling === 'number' ? ceiling : ceiling[scope.screen]!)
      || seen.has(scopeKey(scope))) return false
    seen.add(scopeKey(scope))
  }
  return true
}

export function validateBaseline(entries: BaselineEntry[]) {
  const seen = new Set<string>()
  for (const entry of entries) {
    const issue = /^https:\/\/github\.com\/gobha-me\/machaira\/issues\/(\d+)$/.exec(entry.issue)
    const id = Number(issue?.[1])
    const row = approved.get(id)
    if (!row || entry.rule !== row[0] || entry.node !== row[1] || seen.has(entry.issue)
      || typeof entry.reason !== 'string' || !entry.reason.trim()
      || !validScopes(entry, id, row[2], row[3])) {
      throw new Error(`Invalid baseline entry (approved issue, rule, selector, scope and node ceilings required): ${JSON.stringify(entry)}`)
    }
    seen.add(entry.issue)
  }
}

export type Finding = {
  rule: string; impact: string | null | undefined; target: unknown; html: string; failureSummary?: string
  disposition: 'new' | 'baselined' | 'best-practice' | 'aaa'; issue?: string
  baselineOverflow?: { maximum: number; observed: number }
}
export type Observation = Scope & { findings: Finding[] }

export function staleEntries(entries: BaselineEntry[], observations: Observation[]) {
  const matched = new Set(observations.flatMap(o =>
    o.findings.filter(f => f.issue).map(f => JSON.stringify([f.issue, scopeKey(o)]))))
  return entries.flatMap(entry => entry.scopes
    .map(scope => ({ issue: entry.issue, scope: scopeKey(scope) }))
    .filter(({ issue, scope }) => !matched.has(JSON.stringify([issue, scope]))))
}

export function scopeKey(scope: Scope): string {
  return `${scope.readerFont ? scope.readerFont + '/' : ''}${scope.theme}/${scope.viewport}/${scope.screen}`
}

export function baselineCoverage(expected: readonly string[], observations: Observation[], entries: BaselineEntry[]) {
  const observed = new Set(observations.map(scopeKey))
  const missing = expected.filter(scope => !observed.has(scope))
  // A row cannot be judged stale until all expected scopes have been audited.
  return { missing, stale: missing.length === 0 ? staleEntries(entries, observations) : null }
}

export function matrixFailures(expected: readonly string[], observations: Observation[], entries: BaselineEntry[]) {
  return {
    ...baselineCoverage(expected, observations, entries),
    actualScopes: observations.map(scopeKey).sort(),
    newFailures: observations.flatMap(({ findings, ...scope }) =>
      findings.filter(f => f.disposition === 'new').map(f => ({ ...scope, ...f })))
  }
}

export async function audit(page: Page, scope: Scope, baseline: BaselineEntry[]): Promise<Observation> {
  const findings: Finding[] = []
  const eligible = baseline.flatMap(entry => {
    const match = entry.scopes.find(s => scopeKey(s) === scopeKey(scope))
    return match && Number.isInteger(match.maxNodes) && match.maxNodes > 0 ? [{ entry, maximum: match.maxNodes }] : []
  })
  for (const aaa of [false, true]) {
    const result = await new AxeBuilder({ page })
      .withTags(aaa ? [AAA_TAG] : [...FAILING_TAGS, BEST_PRACTICE_TAG]).analyze()
    for (const violation of result.violations) {
      const enforced = !aaa && (violation.tags.some(tag => FAILING_TAGS.includes(tag))
        || FAILING_BEST_PRACTICE_RULES.includes(violation.id))
      for (const node of violation.nodes) {
        let entry: BaselineEntry | undefined
        if (enforced && node.target.length === 1 && typeof node.target[0] === 'string') {
          const target = node.target[0]
          const candidates = eligible.filter(({ entry }) => entry.rule === violation.id)
          for (const { entry: candidate } of candidates) {
            if (await page.locator(target).evaluate((el, selector) => el.matches(selector), candidate.node)) { entry = candidate; break }
          }
        }
        findings.push({ rule: violation.id, impact: violation.impact, target: node.target, html: node.html,
          failureSummary: node.failureSummary,
          disposition: aaa ? 'aaa' : !enforced ? 'best-practice' : entry ? 'baselined' : 'new',
          ...(entry ? { issue: entry.issue } : {}) })
      }
    }
  }
  // Fail closed if a broad selector matches more failing nodes than reviewed.
  // Report every matched node as new on overflow rather than depending on axe's
  // ordering to guess which one was introduced by the regression.
  for (const { entry, maximum } of eligible) {
    const matched = findings.filter(f => f.disposition === 'baselined' && f.issue === entry.issue)
    if (matched.length > maximum) {
      for (const finding of matched) {
        finding.disposition = 'new'
        finding.baselineOverflow = { maximum, observed: matched.length }
      }
    }
  }
  return { ...scope, findings }
}
