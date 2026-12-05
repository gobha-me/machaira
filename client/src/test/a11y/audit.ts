import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { FAILING_TAGS, BEST_PRACTICE_TAG, FAILING_BEST_PRACTICE_RULES, AAA_TAG } from './rules'

export interface Scope { screen: string; theme: string; viewport: number }
export interface BaselineEntry {
  rule: string; node: string; reason: string; issue: string
  screens: string[]; themes: string[]; viewports: number[]
}

// Reviewed scope ceilings: entries may disappear, and their coverage may shrink,
// but cannot be repurposed to excuse other screens, controls, or themes.
const approved = new Map<number, readonly [string, string, readonly string[]]>([
  [314, ['label-content-name-mismatch', '#reader-translation-picker .trans-item', ['translation picker']]],
  [315, ['region', '.passage-actions', ['passage actions']]],
  [316, ['button-name', 'button.toggle[role="switch"]', ['settings']]],
  [317, ['landmark-unique', '.app-main', ['library']]],
  [318, ['page-has-heading-one', 'html', ['journal']]],
  [319, ['color-contrast', '#study-partner :is(#study-partner-title, .dn-title)', ['study partner']]],
  [320, ['color-contrast', '.drawer :is(#library-details-title, p:not([class]), dd, .coverage > span)', ['library available details', 'library installed details']]],
  [321, ['color-contrast', '.entry-dialog :is(#search-entry-title, .entry-text)', ['search entry dialog']]],
  [322, ['color-contrast', '.item .tagchip', ['journal']]],
  [323, ['color-contrast', '.source-card .installed', ['library']]]
] as const)

function subset<T>(values: T[], allowed: readonly T[]) {
  return Array.isArray(values) && values.length > 0 && new Set(values).size === values.length
    && values.every(value => allowed.includes(value))
}

export function validateBaseline(entries: BaselineEntry[]) {
  const seen = new Set<string>()
  for (const entry of entries) {
    const issue = /^https:\/\/github\.com\/gobha-me\/machaira\/issues\/(\d+)$/.exec(entry.issue)
    const id = Number(issue?.[1])
    const row = approved.get(id)
    if (!row || entry.rule !== row[0] || entry.node !== row[1] || seen.has(entry.issue)
      || typeof entry.reason !== 'string' || !entry.reason.trim()
      || !subset(entry.screens, row[2])
      || !subset(entry.themes, id < 319 ? ['paper', 'ink', 'cream', 'softBlue'] : ['ink'])
      || !subset(entry.viewports, id === 319 ? [320] : id === 323 ? [1280] : [320, 1280])) {
      throw new Error(`Invalid baseline entry (approved issue, rule, selector and scope required): ${JSON.stringify(entry)}`)
    }
    seen.add(entry.issue)
  }
}

export type Finding = {
  rule: string; impact: string | null | undefined; target: unknown; html: string; failureSummary?: string
  disposition: 'new' | 'baselined' | 'best-practice' | 'aaa'; issue?: string
}
export type Observation = Scope & { findings: Finding[] }

export function staleEntries(entries: BaselineEntry[], observations: Observation[]) {
  const matched = new Set(observations.flatMap(o => o.findings.map(f => f.issue)))
  return entries.filter(entry => !matched.has(entry.issue))
}

export function scopeKey(scope: Scope): string {
  return `${scope.theme}/${scope.viewport}/${scope.screen}`
}

export function baselineCoverage(expected: readonly string[], observations: Observation[], entries: BaselineEntry[]) {
  const observed = new Set(observations.map(scopeKey))
  const missing = expected.filter(scope => !observed.has(scope))
  // A row cannot be judged stale until all expected scopes have been audited.
  return { missing, stale: missing.length === 0 ? staleEntries(entries, observations) : null }
}

export async function audit(page: Page, scope: Scope, baseline: BaselineEntry[]): Promise<Observation> {
  const findings: Finding[] = []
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
          const candidates = baseline.filter(e => e.rule === violation.id && e.screens.includes(scope.screen)
            && e.themes.includes(scope.theme) && e.viewports.includes(scope.viewport))
          for (const candidate of candidates) {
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
  return { ...scope, findings }
}
