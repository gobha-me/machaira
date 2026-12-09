import { readFileSync } from 'node:fs'
import { bookName, type CrossReferenceMapNode, type CrossReferenceMapPayload, type CrossReferenceMapScope } from '@machaira/scripture'

// Keep the real 66-book axis (and book/chapter drill-down dimensions), rather
// than a two-book mock that conceals the dense non-canvas controls.
const bounds = JSON.parse(readFileSync(new URL('../../../../../server/resources/canonical-verses.json', import.meta.url), 'utf8')) as Record<string, number[]>

// Four real representative rows from the bundled OpenBible snapshot, not
// the full production aggregate. The fixture counts its own directed rows.
const references = [
  ['Gen.1.1', 'Rev.14.7'],
  ['Rev.14.7', 'Gen.22.12'],
  ['Gen.1.1', 'Ps.134.3'],
  ['Gen.1.1', 'Acts.14.15']
] as const

export function mapFixture(scope: CrossReferenceMapScope = {}): CrossReferenceMapPayload {
  const nodes = Object.entries(bounds).flatMap<CrossReferenceMapNode>(([book, chapters]) => {
    const label = bookName(book)
    if (book !== scope.book) return [{ id: book, book, chapter: null, verse: null, label }]
    return chapters.flatMap<CrossReferenceMapNode>((count, i) => {
      const chapter = i + 1
      if (chapter !== scope.chapter) return [{ id: `${book}.${chapter}`, book, chapter, verse: null, label: `${label} ${chapter}` }]
      return Array.from({ length: count }, (_, n) => ({ id: `${book}.${chapter}.${n + 1}`, book, chapter, verse: n + 1, label: `${label} ${chapter}:${n + 1}` }))
    })
  })
  const inScope = (ref: string) => !scope.book || ref.split('.')[0] === scope.book && (!scope.chapter || Number(ref.split('.')[1]) === scope.chapter)
  const key = (reference: string) => {
    const [book, chapter] = reference.split('.')
    if (book !== scope.book) return book!
    return Number(chapter) === scope.chapter ? reference : `${book}.${chapter}`
  }
  const edges = references.filter(([source, target]) => inScope(source) || inScope(target))
    .map(([source, target]) => ({ source: key(source), target: key(target), count: 1, sample: { source, target } }))
  return { nodes, edges, totalLinks: references.length, matchedLinks: edges.length }
}

export function mapDistances(scope: CrossReferenceMapScope) {
  return mapFixture(scope).edges.map((_, i) => [0.5, 1.5, 0.9, null][i] ?? null)
}
