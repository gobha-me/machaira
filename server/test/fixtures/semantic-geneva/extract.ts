// Run in a disposable native-enabled checkout containing only the downloaded
// public-domain Geneva1599 module. No server or embedding provider is contacted.
import { writeFileSync } from 'node:fs'
import { getModuleBooks, readPlainChapterWithSummary, refreshLocalModules } from '../../../src/sword.ts'

const destination = process.argv[2]
if (!destination) throw new Error('Provide an output corpus JSON path')
await refreshLocalModules()
const books = await getModuleBooks('Geneva1599')
const chunks: Array<{ book: string; bookName: string; chapter: number; verse: number; content: string }> = []
let skipped = 0
for (const book of books) for (let chapter = 1; chapter <= book.chapters; chapter++) {
  const result = await readPlainChapterWithSummary('Geneva1599', book.code, chapter)
  skipped += result.skippedEmptyCount
  chunks.push(...result.verses.map(({ book, bookName, chapter, verse, content }) => ({ book, bookName, chapter, verse, content })))
}
if (books.length !== 66 || chunks.length !== 31064 || skipped !== 40) throw new Error('Unexpected Geneva corpus version or incomplete module')
writeFileSync(destination, JSON.stringify({ module: 'Geneva1599', books: books.length, skippedEmptyCount: skipped, chunks }))
