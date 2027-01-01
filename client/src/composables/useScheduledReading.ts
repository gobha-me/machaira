import { computed, ref, watch } from 'vue'
import { bookName, type Reading } from '../services/plan'
import { useReader } from '../stores/reader'

export function useScheduledReading() {
  const reader = useReader()
  const requested = ref<Reading | null>(null)
  const error = ref<string | null>(null)
  let generation = 0
  const requestedLabel = computed(() => requested.value
    ? `${bookName(requested.value.book)} ${requested.value.chapter}` : null)

  // A normal navigation supersedes the scheduled preflight's presentation even
  // if the old fetch remains pending. The reader owns the actual commit.
  watch(() => [reader.moduleName, reader.book, reader.chapter, reader.data, reader.loadingChapter], () => {
    generation += 1
    requested.value = null
    error.value = null
  }, { flush: 'sync' })

  async function open(reading: Reading): Promise<boolean> {
    const module = reader.moduleName
    if (!module || requested.value || reader.loadingChapter) return false
    const token = ++generation
    const origin = reader.data
    requested.value = reading
    error.value = null
    try {
      const result = await reader.openAvailableRef({ ...reading, verseStart: null, verseEnd: null }, 'read')
      if (result.ok) return true
      if (token === generation && reader.moduleName === module && reader.data === origin && !reader.loadingChapter) {
        error.value = `Could not open ${bookName(reading.book)} ${reading.chapter} in ${module}. Choose a translation that contains the assignment and try again.`
      }
      return false
    } finally {
      if (token === generation) requested.value = null
    }
  }

  return { requested, requestedLabel, error, open }
}
