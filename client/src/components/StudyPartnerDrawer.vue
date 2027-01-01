<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useSettings } from '../stores/settings'
import { usePassageContext } from '../composables/usePassageContext'
import ModalDialog from './ui/ModalDialog.vue'
import StudyPartner from './StudyPartner.vue'

const props = defineProps<{ returnFocus: HTMLElement | null }>()
const settings = useSettings()
const passage = usePassageContext()
const media = window.matchMedia('(max-width: 768px)')
const mobile = ref(media.matches)
const peeking = ref(false)
const sheet = ref<HTMLElement | null>(null)
const expandButton = ref<HTMLButtonElement | null>(null)
let opener: HTMLElement | null = null
let conversationFocus: HTMLElement | null = null
let swipe: { id: number; x: number; y: number } | null = null

function resize() { mobile.value = media.matches }
function close() { if (settings.studyPartnerOpen) settings.toggle('studyPartnerOpen') }

async function peek() {
  if (!mobile.value || peeking.value) return
  const focus = document.activeElement
  conversationFocus = focus instanceof HTMLElement && sheet.value?.contains(focus) ? focus : null
  peeking.value = true
  await nextTick()
  expandButton.value?.focus({ preventScroll: true })
}

async function expand() {
  peeking.value = false
  await nextTick()
  conversationFocus?.focus({ preventScroll: true })
  conversationFocus = null
}

function startSwipe(event: TouchEvent) {
  const point = event.touches.length === 1 ? event.touches[0] : undefined
  swipe = point ? { id: point.identifier, x: point.clientX, y: point.clientY } : null
}

function moveSwipe(event: TouchEvent) {
  if (event.touches.length !== 1) swipe = null
  // Keep delivery on the handle even when the finger moves into the Reader.
  if (swipe && event.cancelable) event.preventDefault()
}

function endSwipe(event: TouchEvent) {
  const start = swipe
  swipe = null
  if (!start) return
  const point = Array.from(event.changedTouches).find(touch => touch.identifier === start.id)
  if (!point) return
  const lift = start.y - point.clientY
  if (lift >= 40 && lift > Math.abs(point.clientX - start.x)) {
    if (event.cancelable) event.preventDefault()
    void expand()
  }
}

function onKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || event.isComposing) return
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'y') {
    event.preventDefault()
    settings.toggle('studyPartnerOpen')
  } else if (event.key === 'Escape' && settings.studyPartnerOpen && (!mobile.value || peeking.value)
    && document.activeElement?.closest('#study-partner')) {
    event.preventDefault()
    close()
  }
}

watch([() => settings.studyPartnerOpen, mobile], async ([open], [wasOpen]) => {
  if (open && !wasOpen) {
    const focused = document.activeElement
    opener = focused instanceof HTMLElement && focused !== document.body ? focused : null
  }
  if (!open || !mobile.value) {
    peeking.value = false
    conversationFocus = null
    swipe = null
  }
  await nextTick()
  if (open && !mobile.value) document.querySelector<HTMLButtonElement>('#study-partner .close-partner')?.focus({ preventScroll: true })
  if (!open && wasOpen) (opener?.isConnected ? opener : props.returnFocus)?.focus({ preventScroll: true })
})

onMounted(() => {
  media.addEventListener('change', resize)
  window.addEventListener('keydown', onKey)
})
onUnmounted(() => {
  media.removeEventListener('change', resize)
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div
    class="partner-slot"
    :class="{ docked: settings.studyPartnerOpen && !mobile, 'mobile-open': settings.studyPartnerOpen && mobile }"
  >
    <ModalDialog
      v-if="settings.studyPartnerOpen && mobile"
      labelledby="study-partner-title"
      placement="end"
      :active="!peeking"
      :dismiss-on-backdrop="false"
      @close="close"
    >
      <div
        id="study-partner"
        ref="sheet"
        class="partner-drawer mobile-sheet"
        :class="{ 'at-peek': peeking }"
      >
        <div
          v-if="peeking"
          class="partner-peek"
        >
          <button
            ref="expandButton"
            type="button"
            class="partner-expand"
            aria-label="Expand study partner"
            aria-controls="study-partner-conversation"
            aria-expanded="false"
            @click="expand"
            @touchstart.passive="startSwipe"
            @touchmove="moveSwipe"
            @touchend="endSwipe"
            @touchcancel="swipe = null"
          >
            Study partner
          </button>
          <button
            type="button"
            class="partner-peek-close"
            aria-label="Close study partner"
            @click="close"
          >
            ×
          </button>
        </div>
        <StudyPartner
          id="study-partner-conversation"
          :inert="peeking"
          :passage="passage"
          closable
          @close="close"
          @reference-opened="peek"
        />
      </div>
    </ModalDialog>
    <div
      v-else-if="settings.studyPartnerOpen"
      id="study-partner"
      class="partner-drawer"
    >
      <StudyPartner
        :passage="passage"
        closable
        @close="close"
      />
    </div>
  </div>
</template>

<style scoped>
:global(:root) { --study-partner-peek-height: 57px; }

/* The slot stays mounted but reserves no width while closed, so the reader recenters
   into the freed space. On desktop an open drawer docks as a column; below 1100px it
   overlays the reader and takes no layout space at all. */
.partner-slot {
  width: 0;
  flex-shrink: 0;
  position: relative;
  min-height: 0;
  display: flex;
}
.partner-slot.docked { width: clamp(320px, 35vw, 430px); }
.partner-drawer {
  width: 100%;
  min-height: 0;
  display: flex;
  border-left: 1px solid var(--line);
  box-sizing: border-box;
}
.partner-drawer :deep(.partner) { width: 100%; }
@media (width < 1100px) {
  .partner-slot.docked { width: 0; }
  .partner-drawer:not(.mobile-sheet) {
    position: absolute;
    inset: 0 0 0 auto;
    z-index: 40;
    width: clamp(320px, 40vw, 430px);
    box-shadow: -12px 0 30px #0002;
  }
}
.mobile-sheet {
  width: 100%;
  height: 100dvh;
  border: 0;
  padding-top: env(safe-area-inset-top);
  padding-bottom: env(safe-area-inset-bottom);
  box-sizing: border-box;
}
.mobile-sheet.at-peek {
  position: fixed;
  /* Above the mobile Passage tools drawer and its backdrop, below modal dialogs. */
  z-index: 56;
  inset: auto 0 calc(56px + env(safe-area-inset-bottom));
  height: auto;
  padding: 0;
}
/* Retain the conversation's scroll box while the peek controls are visible. */
.at-peek :deep(.partner) {
  position: absolute;
  bottom: 0;
  height: 100dvh;
  box-sizing: border-box;
  padding-block: env(safe-area-inset-top) env(safe-area-inset-bottom);
  visibility: hidden;
}
.partner-peek {
  display: flex;
  width: 100%;
  min-height: var(--study-partner-peek-height);
  box-sizing: border-box;
  border-top: 1px solid var(--line);
  border-radius: 14px 14px 0 0;
  background: var(--card);
  color: var(--ink);
  box-shadow: 0 -6px 20px #0002;
}
.partner-peek button {
  min-width: 44px;
  border: 0;
  background: none;
  color: inherit;
  cursor: pointer;
}
.partner-peek button:focus-visible { outline-offset: -3px; }
.partner-expand {
  flex: 1;
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 6px;
  font: inherit;
  font-weight: 600;
  touch-action: none;
}
.partner-expand::before {
  content: '';
  width: 32px;
  height: 4px;
  border-radius: 4px;
  background: var(--muted);
}
.partner-peek-close { font-size: 22px; }
</style>
