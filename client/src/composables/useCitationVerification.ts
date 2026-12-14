import { findDisplayReferences, type ScriptureTarget } from '@machaira/scripture'
import { ref, shallowReactive, watch, type Ref } from 'vue'
import { api, type ChapterPayload, type ChatMessage } from '../services/api'
import { useReader } from '../stores/reader'

function verseNumbers(data: ChapterPayload) {
  return new Set(data.verses.map(verse => verse.n))
}

export function useCitationVerification(messages: Ref<ChatMessage[]>) {
  const reader = useReader()
  const chapters = shallowReactive(new Map<string, Set<number> | { failedFor: string }>())
  const pending = new Map<string, Promise<ChapterPayload | null>>()
  watch(() => reader.moduleName, () => {
    chapters.clear()
    pending.clear()
  }, { flush: 'sync' })

  // A module switch can precede replacement of the previous book list.
  const booksModule = ref(reader.moduleName)
  watch(() => reader.books, () => { booksModule.value = reader.moduleName }, { flush: 'sync' })

  function available({ book, chapter }: ScriptureTarget) {
    if (!reader.moduleName || booksModule.value !== reader.moduleName || !reader.books.length) return null
    return reader.books.some(entry => entry.code === book && chapter <= entry.chapters)
  }

  // Wait for complete references before fetching. A streaming "John 12" may
  // otherwise trigger lookups for both chapter 1 and chapter 12.
  const replies = () => messages.value
    .filter(message => message.role === 'assistant' && message.status !== 'streaming')
    .map(({ id, content }) => ({ id, content }))
  watch([() => reader.moduleName, () => reader.data, () => reader.books, replies],
    async ([module, data, , answers], _, onCleanup) => {
      if (!module) return
      let stale = false
      onCleanup(() => { stale = true })
      if (data?.module === module) chapters.set(`${data.book}/${data.chapter}`, verseNumbers(data))

      // Only retry a failure when a later reply cites that chapter. Keep the
      // failed state visible until a successful lookup replaces it.
      const needed = new Map<string, { target: ScriptureTarget; replyId: string }>()
      for (const answer of answers) {
        for (const { target } of findDisplayReferences(answer.content)) {
          needed.set(`${target.book}/${target.chapter}`, { target, replyId: answer.id })
        }
      }
      // Read one chapter at a time, even when restoring a long conversation.
      for (const [key, { target, replyId }] of needed) {
        const cached = chapters.get(key)
        if (!available(target) || cached instanceof Set || cached?.failedFor === replyId) continue
        const { book, chapter } = target
        let request = pending.get(key)
        if (!request) {
          request = api.chapter(module, book, chapter).catch(() => null)
          pending.set(key, request)
        }
        const result: ChapterPayload | null = await request
        if (pending.get(key) === request) pending.delete(key)
        if (stale) return
        if (result?.module === module && result.book === book && result.chapter === chapter) {
          chapters.set(key, verseNumbers(result))
        } else {
          chapters.set(key, { failedFor: replyId })
        }
      }
    }, { immediate: true })

  return (target: ScriptureTarget) => {
    const { book, chapter, verseStart, verseEnd } = target
    const availability = available(target)
    if (!availability) return availability
    const verses = chapters.get(`${book}/${chapter}`)
    if (!verses) return null
    if ('failedFor' in verses) return 'failed' as const
    if (!verses.size) return false
    if (verseStart === null) return true
    for (let n = verseStart; n <= (verseEnd ?? verseStart); n++) {
      if (!verses.has(n)) return false
    }
    return true
  }
}
