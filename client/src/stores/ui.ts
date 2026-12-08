import { defineStore } from 'pinia'
import { computed, inject, ref } from 'vue'
import { routerKey } from 'vue-router'

export type ScreenId = 'read' | 'plan' | 'study' | 'map' | 'search' | 'library' | 'journal' | 'settings'

export const SCREENS: { id: ScreenId; label: string }[] = [
  { id: 'read', label: 'Read' },
  { id: 'plan', label: 'Plan' },
  { id: 'study', label: 'Study' },
  { id: 'map', label: 'Map' },
  { id: 'search', label: 'Search' },
  { id: 'library', label: 'Library' },
  { id: 'journal', label: 'Journal' },
  { id: 'settings', label: 'Settings' }
]

export const useUi = defineStore('ui', () => {
  const router = inject(routerKey, null)
  const screen = computed<ScreenId>(() =>
    SCREENS.find((entry) => entry.id === router?.currentRoute.value.name)?.id ?? 'read'
  )
  const settingsSection = ref<'semantic-search' | 'study-partner' | null>(null)
  function go(next: ScreenId): void {
    // The general-book reader is outside the rail and reports 'read' as its screen,
    // but the Read tab must still leave it.
    if (router && (next !== screen.value || router.currentRoute.value.name === 'book')) void router.push({ name: next })
  }
  function openGeneralBook(module: string, entry?: string): void {
    if (!router || !module) return
    // Keep entry and book changes in Back/Forward history while remembering
    // how far Close book needs to go to reach the screen that opened it.
    const previousSteps = router.options.history.state.bookHistorySteps
    const bookHistorySteps = router.currentRoute.value.name !== 'book' ? 1
      : typeof previousSteps === 'number' && previousSteps > 0 ? previousSteps + 1 : 0
    void router.push({
      name: 'book', params: { module }, query: entry ? { entry } : {}, state: { bookHistorySteps }
    })
  }
  function closeGeneralBook(): void {
    if (!router || router.currentRoute.value.name !== 'book') return
    const steps = router.options.history.state.bookHistorySteps
    if (typeof steps === 'number' && steps > 0) router.go(-steps)
    else void router.replace({ name: 'library' })
  }
  function openSemanticSettings(): void {
    settingsSection.value = 'semantic-search'
    go('settings')
  }
  function openStudyPartnerSettings(): void {
    settingsSection.value = 'study-partner'
    go('settings')
  }
  function findRelated(phrase: string): void {
    const query = phrase.trim()
    if (router && query) void router.push({ name: 'search', query: { related: query } })
  }
  return { screen, settingsSection, go, openGeneralBook, closeGeneralBook, openSemanticSettings, openStudyPartnerSettings, findRelated }
})
