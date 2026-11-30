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
  const settingsSection = ref<'semantic-search' | null>(null)
  function go(next: ScreenId): void {
    // The general-book reader is outside the rail and reports 'read' as its screen,
    // but the Read tab must still leave it.
    if (router && (next !== screen.value || router.currentRoute.value.name === 'book')) void router.push({ name: next })
  }
  function openGeneralBook(module: string, entry?: string): void {
    if (!router || !module) return
    void router.push({ name: 'book', params: { module }, query: entry ? { entry } : {} })
  }
  function openSemanticSettings(): void {
    settingsSection.value = 'semantic-search'
    go('settings')
  }
  function findRelated(phrase: string): void {
    const query = phrase.trim()
    if (router && query) void router.push({ name: 'search', query: { related: query } })
  }
  return { screen, settingsSection, go, openGeneralBook, openSemanticSettings, findRelated }
})
