<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useSettings } from '../stores/settings'
import {
  BookOpen, NotebookTabs, Search as SearchIcon, PenLine, Menu,
  Settings as SettingsIcon, Library as LibraryIcon, Map as MapIcon, CalendarCheck, Headphones, Pause, Play, X
} from '@lucide/vue'
import { useUi, SCREENS } from '../stores/ui'
import { useReadingPlan } from '../stores/readingPlan'
import type { ScreenId } from '../stores/ui'
import ModalDialog from './ui/ModalDialog.vue'
import type { ListenState } from '../composables/readerPlayback'

const props = defineProps<{ listenState?: ListenState; listenDisabled?: boolean }>()
const emit = defineEmits<{ listen: [] }>()
const settings = useSettings()
const route = useRoute()
const ui = useUi()
const listenActions = {
  listen: { label: 'Listen', icon: Headphones },
  cancel: { label: 'Cancel listening', icon: X },
  start: { label: 'Start audio', icon: Play },
  retry: { label: 'Retry audio', icon: Play },
  replay: { label: 'Replay', icon: Play },
  resume: { label: 'Resume', icon: Play },
  pause: { label: 'Pause', icon: Pause }
} satisfies Record<ListenState, { label: string; icon: typeof Play }>
const listenAction = computed(() => listenActions[props.listenState ?? 'listen'])
const plan = useReadingPlan()

// The Plan tab is opt-in — it only appears once the reading plan is turned on.
const visibleScreens = computed(() => SCREENS.filter((s) => s.id !== 'plan' || plan.enabled))

const phoneTabs = [
  { id: 'read', label: 'Read', icon: BookOpen },
  { id: 'study', label: 'Study', icon: NotebookTabs },
  { id: 'search', label: 'Search', icon: SearchIcon },
  { id: 'journal', label: 'Journal', icon: PenLine }
] as const
const moreItems = [
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
  { id: 'library', label: 'Library', icon: LibraryIcon },
  { id: 'map', label: 'Map', icon: MapIcon },
  { id: 'plan', label: 'Plan', icon: CalendarCheck }
] as const
const visibleMoreItems = computed(() => moreItems.filter((s) => s.id !== 'plan' || plan.enabled))
const moreActive = computed(() => visibleMoreItems.value.some((s) => s.id === ui.screen))
const moreOpen = ref(false)
const moreButton = ref<HTMLButtonElement | null>(null)
const phone = window.matchMedia('(max-width: 768px)')

function openMore() {
  // Safari does not always focus a button on tap. Ensure ModalDialog captures the opener.
  moreButton.value?.focus()
  moreOpen.value = true
}
function closeMore() { moreOpen.value = false }
function chooseMore(id: ScreenId) {
  ui.go(id)
  closeMore()
}
watch(() => settings.simpleMode, (simple) => { if (simple) closeMore() })
function resize() {
  if (!phone.matches) closeMore()
}

onMounted(() => phone.addEventListener('change', resize))
onUnmounted(() => phone.removeEventListener('change', resize))
</script>

<template>
  <nav
    class="rail"
    aria-label="Main navigation"
  >
    <div
      v-if="settings.simpleMode"
      class="simple-nav"
    >
      <button
        type="button"
        :aria-current="route.name === 'read' ? 'page' : undefined"
        @click="ui.go('read')"
      >
        <BookOpen
          :size="24"
          aria-hidden="true"
        />
        Read
      </button>
      <button
        type="button"
        :disabled="listenDisabled"
        @click="emit('listen')"
      >
        <component
          :is="listenAction.icon"
          :size="24"
          aria-hidden="true"
        />
        {{ listenAction.label }}
      </button>
      <button
        type="button"
        :aria-current="ui.screen === 'journal' ? 'page' : undefined"
        @click="ui.go('journal')"
      >
        <PenLine
          :size="24"
          aria-hidden="true"
        />
        Notes
      </button>
    </div>
    <template v-else>
      <div class="brand">
        <div class="brand-mark" />
        <div class="brand-name serif">
          Sword
        </div>
      </div>
      <div class="rail-items">
        <button
          v-for="s in visibleScreens"
          :key="s.id"
          class="rail-btn hover-soft"
          :aria-current="ui.screen === s.id ? 'page' : undefined"
          @click="ui.go(s.id)"
        >
          <span
            class="rail-dot"
            :style="{ background: ui.screen === s.id ? 'var(--accent)' : 'transparent' }"
          />
          <span
            class="rail-label"
            :style="{
              color: ui.screen === s.id ? 'var(--accent)' : 'var(--muted)',
              fontWeight: ui.screen === s.id ? 700 : 500
            }"
          >{{ s.label }}</span>
        </button>
      </div>
      <div class="rail-foot">
        ⌘K<br>search
      </div>
      <div class="tab-bar">
        <button
          v-for="tab in phoneTabs"
          :key="tab.id"
          type="button"
          class="tab"
          :class="{ active: ui.screen === tab.id }"
          :aria-current="ui.screen === tab.id ? 'page' : undefined"
          @click="ui.go(tab.id)"
        >
          <component
            :is="tab.icon"
            :size="24"
            :stroke-width="1.75"
            aria-hidden="true"
            focusable="false"
          />
          <span class="tab-label">{{ tab.label }}</span>
        </button>
        <button
          ref="moreButton"
          type="button"
          class="tab"
          :class="{ active: moreActive }"
          :aria-current="moreActive ? 'page' : undefined"
          aria-haspopup="dialog"
          :aria-expanded="moreOpen"
          @click="openMore"
        >
          <Menu
            :size="24"
            :stroke-width="1.75"
            aria-hidden="true"
            focusable="false"
          />
          <span class="tab-label">More</span>
        </button>
      </div>
    </template>
  </nav>
  <ModalDialog
    v-if="moreOpen && !settings.simpleMode"
    labelledby="more-title"
    placement="above-phone-bar"
    @close="closeMore"
  >
    <div class="more-sheet">
      <h2 id="more-title">
        More
      </h2>
      <button
        v-for="item in visibleMoreItems"
        :key="item.id"
        type="button"
        class="more-row"
        :class="{ active: ui.screen === item.id }"
        :aria-current="ui.screen === item.id ? 'page' : undefined"
        @click="chooseMore(item.id)"
      >
        <component
          :is="item.icon"
          :size="24"
          :stroke-width="1.75"
          aria-hidden="true"
          focusable="false"
        />
        {{ item.label }}
      </button>
      <button
        type="button"
        class="more-close"
        @click="closeMore"
      >
        Close
      </button>
    </div>
  </ModalDialog>
</template>

<style scoped>
.rail {
  width: 96px;
  flex-shrink: 0;
  border-right: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 22px 0 18px;
}
.simple-nav { display: flex; flex-direction: column; width: 100%; gap: 6px; padding: 0 4px; }
.simple-nav button {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  min-height: 64px; min-width: 44px; width: 100%; padding: 6px 2px;
  border: 2px solid transparent; border-radius: 8px; background: none; color: var(--ink);
  font: 600 16px/1.2 var(--font-ui); cursor: pointer; overflow-wrap: anywhere;
}
.simple-nav button[aria-current="page"] { border-color: var(--accent); background: var(--soft); }
.simple-nav button:disabled { opacity: .6; cursor: default; }
.brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-bottom: 34px;
}
.brand-mark {
  width: 8px;
  height: 8px;
  background: var(--accent);
  transform: rotate(45deg);
}
.brand-name {
  font-style: italic;
  font-weight: 600;
  font-size: 16px;
  letter-spacing: 0.06em;
}
.rail-items {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
}
.rail-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  background: none;
  border: none;
  cursor: pointer;
  padding: 11px 0;
  width: 100%;
}
.rail-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
}
.rail-label {
  font-size: 10.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
}
.rail-foot {
  margin-top: auto;
  font-size: 10px;
  color: var(--muted);
  letter-spacing: 0.08em;
  text-align: center;
  line-height: 1.7;
}

.tab-bar {
  display: none;
}
.more-sheet {
  width: 100%;
  max-height: 100%;
  overflow-y: auto;
  padding: 12px max(16px, env(safe-area-inset-right)) 8px max(16px, env(safe-area-inset-left));
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 16px 16px 0 0;
  color: var(--ink);
}
.more-sheet h2 {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 600;
}
.more-row,
.more-close {
  border: 0;
  background: none;
  color: var(--muted);
  font-weight: 500;
  cursor: pointer;
  transition: color 120ms;
}
.more-row {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 56px;
  gap: 16px;
  padding: 8px 0;
  font-size: calc(16px * min(var(--vs, 1), 1.3));
  text-align: left;
}
.more-row svg,
.tab svg {
  flex-shrink: 0;
}
.more-row.active,
.tab.active {
  color: var(--accent);
  font-weight: 600;
}
.more-close {
  width: 100%;
  min-height: 44px;
  font-size: 14px;
  border-top: 1px solid var(--line);
}
@media (max-width: 768px) {
  .rail {
    width: 100%;
    height: calc(56px + env(safe-area-inset-bottom));
    flex-direction: row;
    align-items: stretch;
    padding: 0 0 env(safe-area-inset-bottom);
    border-top: 1px solid var(--line);
    border-right: 0;
    background: var(--paper);
  }
  .rail:has(.simple-nav) { height: auto; min-height: calc(64px + env(safe-area-inset-bottom)); }
  .simple-nav { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; padding: 3px; }
  .brand,
  .rail-items,
  .rail-foot {
    display: none;
  }
  .tab-bar {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    width: 100%;
  }
  .tab {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 0;
    padding: 6px 0 0;
    border: 0;
    background: none;
    color: var(--muted);
    font-weight: 500;
    cursor: pointer;
    transition: color 120ms;
  }
  .tab:focus-visible {
    outline-offset: -2px;
  }
  .tab.active::before {
    content: '';
    position: absolute;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    width: 32px;
    height: 4px;
    border-radius: 2px;
    background: var(--accent);
  }
  .tab-label {
    font-size: calc(12px * min(var(--vs, 1), 1.3));
    line-height: 1.15;
    white-space: nowrap;
  }
}
@media (prefers-reduced-motion: reduce), (update: slow), (update: none) {
  .tab,
  .more-row,
  .more-close {
    transition: none;
  }
}
</style>
