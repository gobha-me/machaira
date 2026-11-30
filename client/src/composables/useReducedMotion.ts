import { computed, getCurrentScope, onScopeDispose, ref, type ComputedRef } from 'vue'
import { useSettings } from '../stores/settings'
import { motionReduced } from '../theme'

const QUERY = '(prefers-reduced-motion: reduce)'

/**
 * Whether motion should be reduced for the active member: their Reduce motion setting, then
 * a motion-reducing theme (E-ink), then the OS `prefers-reduced-motion` media query.
 */
export function useReducedMotion(): ComputedRef<boolean> {
  const settings = useSettings()
  const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(QUERY)
    : null
  const osReduced = ref(media?.matches === true)
  const update = () => { osReduced.value = media?.matches === true }
  media?.addEventListener?.('change', update)
  if (getCurrentScope()) onScopeDispose(() => media?.removeEventListener?.('change', update))
  return computed(() => motionReduced(settings.reduceMotion, settings.theme, osReduced.value))
}
