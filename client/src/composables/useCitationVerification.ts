import { findDisplayReferences, type ScriptureTarget } from '@machaira/scripture'
import { ref, shallowReactive, watch, type Ref } from 'vue'
import { api, type ChapterPayload, type ChatMessage } from '../services/api'
import { useReader } from '../stores/reader'

function verseNumbers(data: ChapterPayload) {
  return new Set(data.verses.map(verse => verse.n))
}

export function useCitationVerification(messages: Ref<ChatMessage[]>) {
  const reader = useReader()
  const chapters = shallowReactive(new Map<string, Set<number> | null>())
  watch(() => reader.moduleName, () => chapters.clear(), { flush: 'sync' })

  // A module switch can precede replacement of the previous book list.
  const booksModule = ref(reader.moduleName)
  watch(() => reader.books, () => { booksModule.value = reader.moduleName }, { flush: 'sync' })

  function available({ book, chapter }: ScriptureTarget) {
    if (!reader.moduleName || booksModule.value !== reader.moduleName || !reader.books.length) return null
    return reader.books.some(entry => entry.code === book && chapter <= entry.chapters)
  }

  // Wait for complete references before fetching. A streaming "John 12" may
  // otherwise trigger lookups for both chapter 1 and chapter 12.
  const replies = () => messages.value.map(message =>
    message.role === 'assistant' && message.status !== 'streaming' ? message.content : ''
  )
  watch([() => reader.moduleName, () => reader.data, () => reader.books, replies],
    async ([module, data, , answers], _, onCleanup) => {
      if (!module) return
      let stale = false
      onCleanup(() => { stale = true })
      if (data?.module === module) chapters.set(`${data.book}/${data.chapter}`, verseNumbers(data))

      // Read one chapter at a time, even when restoring a long conversation.
      const attempted = new Set<string>()
      for (const answer of answers) {
        for (const { target } of findDisplayReferences(answer)) {
          const { book, chapter } = target
          const key = `${book}/${chapter}`
          if (!available(target) || chapters.get(key) || attempted.has(key)) continue
          attempted.add(key)
          chapters.delete(key)
          const result: ChapterPayload | null = await api.chapter(module, book, chapter).catch(() => null)
          if (stale) return
          if (result?.module === module && result.book === book && result.chapter === chapter) {
            chapters.set(key, verseNumbers(result))
          } else {
            chapters.set(key, null)
          }
        }
      }
    }, { immediate: true })

  return (target: ScriptureTarget) => {
    const { book, chapter, verseStart, verseEnd } = target
    const availability = available(target)
    if (!availability) return availability
    const verses = chapters.get(`${book}/${chapter}`)
    if (verses === null) return 'failed' as const
    if (!verses) return null
    if (!verses.size) return false
    if (verseStart === null) return true
    for (let n = verseStart; n <= (verseEnd ?? verseStart); n++) {
      if (!verses.has(n)) return false
    }
    return true
  }
}
