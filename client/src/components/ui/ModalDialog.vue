<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { activateModal, deactivateModal, isForeground } from './modalStack'

const props = withDefaults(defineProps<{
  labelledby: string
  placement?: 'end' | 'above-phone-bar'
  active?: boolean
  dismissOnBackdrop?: boolean
}>(), { placement: undefined, active: true, dismissOnBackdrop: true })
const emit = defineEmits<{ (event: 'close'): void }>()
const root = ref<HTMLElement | null>(null)
const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
let entry: ReturnType<typeof activateModal> | undefined

function controls(): HTMLElement[] {
  return Array.from(root.value?.querySelectorAll<HTMLElement>(
    'button, a[href], input:not([type="hidden"]), select, textarea, [tabindex]'
  ) ?? []).filter((element) => {
    if (element.tabIndex < 0 || element.matches(':disabled') || element.closest('[hidden], [inert]')) return false
    for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    }
    return true
  })
}

function focusFirst(): void {
  (controls()[0] ?? root.value)?.focus()
}

function containFocus(event: FocusEvent): void {
  if (!isForeground(entry)) return
  if (event.target instanceof Node && !root.value?.contains(event.target)) focusFirst()
}

function onKeydown(event: KeyboardEvent): void {
  if (!isForeground(entry)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    emit('close')
  } else if (event.key === 'Tab') {
    const targets = controls()
    const index = targets.indexOf(document.activeElement as HTMLElement)
    event.preventDefault()
    if (!targets.length) {
      root.value?.focus()
      return
    }
    const next = index < 0 ? (event.shiftKey ? targets.length - 1 : 0)
      : (index + (event.shiftKey ? -1 : 1) + targets.length) % targets.length
    const target = targets[next] ?? root.value
    target?.focus()
  }
}

function closeForeground(): void {
  if (props.dismissOnBackdrop && isForeground(entry)) emit('close')
}

onMounted(() => {
  document.addEventListener('focusin', containFocus)
  // A removed focused control can leave focus on body; keep Tab contained there too.
  document.addEventListener('keydown', onKeydown)
  watch(() => props.active, (active) => {
    if (active && root.value) {
      entry = activateModal(root.value, opener, focusFirst)
      focusFirst()
    } else if (entry) {
      deactivateModal(entry, { remainsMounted: true })
      entry = undefined
    }
  }, { immediate: true, flush: 'post' })
})

onBeforeUnmount(() => {
  document.removeEventListener('focusin', containFocus)
  document.removeEventListener('keydown', onKeydown)
  if (entry) deactivateModal(entry)
})
</script>

<template>
  <Teleport to="body">
    <!-- eslint-disable-next-line vuejs-accessibility/click-events-have-key-events, vuejs-accessibility/no-static-element-interactions -- Backdrop dismissal supplements the dialog Escape handler and explicit close controls. -->
    <div
      ref="root"
      :class="{
        'dialog-backdrop': active,
        'at-end': active && placement === 'end',
        'above-phone-bar': active && placement === 'above-phone-bar'
      }"
      :role="active ? 'dialog' : undefined"
      :aria-modal="active ? 'true' : undefined"
      :aria-labelledby="active ? labelledby : undefined"
      :tabindex="active ? -1 : undefined"
      @click.self="closeForeground"
    >
      <slot />
    </div>
  </Teleport>
</template>

<style scoped>
.dialog-backdrop { position: fixed; z-index: 80; inset: 0; display: grid; place-items: center; padding: 20px; background: #0007; }
.dialog-backdrop.at-end { display: flex; justify-content: flex-end; padding: 0; }
.dialog-backdrop.above-phone-bar {
  display: flex;
  align-items: flex-end;
  padding: env(safe-area-inset-top) 0 calc(56px + env(safe-area-inset-bottom));
}
</style>
