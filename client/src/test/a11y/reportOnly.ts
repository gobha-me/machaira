import { scopeKey, type Observation } from './audit'

type Group = {
  screen: string
  viewport: number
  theme: string
  font: string
  policy: string
  rule: string
  count: number
}

function cell(value: string | number): string {
  return String(value).replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')
}

/** Report-only findings are grouped independently of the matrix's failure gate. */
export function renderReportOnly(observations: readonly Observation[], expected: readonly string[]): string {
  const groups = new Map<string, Group>()
  const audited = new Set(observations.map(scopeKey))
  const covered = expected.filter(key => audited.has(key)).length
  for (const observation of observations) {
    for (const finding of observation.findings) {
      if (finding.disposition !== 'aaa' && finding.disposition !== 'best-practice') continue
      const key = JSON.stringify([scopeKey(observation), finding.disposition, finding.rule])
      const group = groups.get(key)
      if (group) group.count++
      else groups.set(key, {
        screen: observation.screen,
        viewport: observation.viewport,
        theme: observation.theme,
        font: observation.readerFont ?? 'default',
        policy: finding.disposition === 'aaa' ? 'AAA' : 'Best practice',
        rule: finding.rule,
        count: 1
      })
    }
  }
  const lines = [
    '# Accessibility report-only findings',
    '',
    `${covered} of ${expected.length} scopes audited.${covered < expected.length ? ' **Partial audit:** unaudited scopes have no findings yet.' : ''}`,
    '',
    'These AAA and advisory best-practice findings are informational only; they do not fail the audit. Failing AA and enforced best-practice findings remain in the JSON report.',
    ''
  ]
  if (!groups.size) lines.push('No report-only findings in audited scopes.')
  else {
    lines.push('| Screen | Viewport (px) | Theme | Reader font | Policy | Rule | Nodes |',
      '| --- | ---: | --- | --- | --- | --- | ---: |')
    const sorted = [...groups.values()].sort((a, b) =>
      a.screen.localeCompare(b.screen) || a.viewport - b.viewport || a.theme.localeCompare(b.theme)
      || a.font.localeCompare(b.font) || a.policy.localeCompare(b.policy) || a.rule.localeCompare(b.rule))
    for (const row of sorted) {
      lines.push('| ' + [row.screen, row.viewport, row.theme, row.font, row.policy, row.rule, row.count].map(cell).join(' | ') + ' |')
    }
  }
  return lines.join('\n') + '\n'
}
