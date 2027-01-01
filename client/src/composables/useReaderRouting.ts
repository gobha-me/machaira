import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import { passageRoute, readPassage, type PassageLocation } from '../router'
import { useReader } from '../stores/reader'

export function useReaderRouting(ready: Ref<boolean>) {
  const router = useRouter()
  const reader = useReader()
  const routeError = ref<string | null>(null)
  let generation = 0
  let initializationGeneration = 0
  let openingRoute = false
  onScopeDispose(() => {
    generation += 1
    initializationGeneration += 1
  })

  const passage = computed<PassageLocation | null>(() => {
    const { moduleName, book, chapter, data } = reader
    if (!moduleName || !book || reader.loadingChapter || reader.error ||
      data?.module !== moduleName || data.book !== book || data.chapter !== chapter) return null
    return {
      moduleName, book, chapter,
      verseStart: reader.selectionBounds?.lo ?? null,
      verseEnd: reader.selectionBounds?.hi ?? null
    }
  })
  function matches(target: PassageLocation): boolean {
    return JSON.stringify(target) === JSON.stringify(passage.value)
  }
  function isDetourEntry(): boolean {
    const entry = router.options.history.state.readerDetour
    return !!reader.activeUserId && !!reader.returnAnchor && !!entry &&
      typeof entry === 'object' && 'excursionId' in entry &&
      entry.userId === reader.activeUserId && entry.excursionId === reader.returnAnchor.excursionId
  }
  function routeIntent(): 'read' | 'history' | 'history-detour' {
    // A Map visit adopts the target only while the excursion it left is still active.
    const anchor = reader.returnAnchor
    if (anchor && router.options.history.state.readerAdoptExcursion === anchor.excursionId) return 'read'
    return isDetourEntry() ? 'history-detour' : 'history'
  }
  function readerRoute(target: PassageLocation) {
    const anchor = reader.returnAnchor
    const readerDetour = reader.onDetour && anchor && reader.activeUserId
      ? { userId: reader.activeUserId, excursionId: anchor.excursionId } : null
    return { ...passageRoute(target), state: { readerDetour, readerAdoptExcursion: null } }
  }
  function landingRoute() {
    return passage.value ? readerRoute(passage.value) : { name: 'read' }
  }

  async function initialize(): Promise<void> {
    const initialization = ++initializationGeneration
    const userId = reader.activeUserId
    await router.isReady()
    const route = router.currentRoute.value
    const target = readPassage(route)
    const result = await reader.init(target ?? undefined, routeIntent())
    if (initialization !== initializationGeneration || userId !== reader.activeUserId) return
    if (route === router.currentRoute.value) {
      const malformed = route.name === 'read' && Object.values(route.params).some(Boolean) && !target
      routeError.value = result?.ok ? result.notice ?? null
        : result?.error ?? (malformed || (target && !matches(target)) ? 'This passage link is not available in your library.' : null)
      if ((target && !matches(target)) || malformed) await router.replace(landingRoute())
    }
  }

  watch(() => reader.activeUserId, () => {
    generation += 1
    openingRoute = false
    routeError.value = null
  }, { flush: 'sync' })

  watch([() => router.currentRoute.value, ready], async ([route, isReady]) => {
    const request = ++generation
    openingRoute = false
    if (!isReady || route.name !== 'read') return
    const target = readPassage(route)
    const intent = routeIntent()
    if (target && !matches(target)) {
      openingRoute = true
      routeError.value = null
      const result = await reader.openRoute(target, () => request === generation, {
        fallbackToDefault: true, intent
      })
      if (request !== generation) return
      openingRoute = false
      routeError.value = result.ok ? result.notice ?? null : result.error
      if (!result.ok || !matches(target)) await router.replace(landingRoute())
    } else if (target) {
      if (intent === 'read') reader.adoptReadingPlace()
      else reader.restoreHistoryPlace(intent === 'history-detour')
    } else if (passage.value) {
      if (Object.values(route.params).some(Boolean)) {
        routeError.value = 'This passage link is not available in your library.'
      }
      await router.replace(landingRoute())
    }
  }, { flush: 'sync' })

  watch([passage, () => reader.historyVisit, () => reader.onDetour], ([next, visit], [previous, previousVisit, wasOnDetour]) => {
    if (!next || !ready.value || openingRoute || router.currentRoute.value.name !== 'read') return
    const target = readPassage(router.currentRoute.value)
    const explicitVisit = visit !== previousVisit
    const sameTarget = target && matches(target)
    const clearingDetour = wasOnDetour && !reader.onDetour && router.options.history.state.readerDetour != null
    if (sameTarget && !explicitVisit && !clearingDetour && reader.onDetour === isDetourEntry()) return
    // Chapter navigation belongs in Back/Forward history. Verse selection updates the
    // shareable URL in place, so selecting a range does not fill history with clicks.
    const sameChapter = previous && next.moduleName === previous.moduleName &&
      next.book === previous.book && next.chapter === previous.chapter
    const replace = !target || (!explicitVisit && (sameChapter || sameTarget))
    void router[replace ? 'replace' : 'push']({ ...readerRoute(next), force: !!sameTarget })
  })

  return { initialize, routeError }
}
