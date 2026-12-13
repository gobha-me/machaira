<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useReader } from '../stores/reader'
import { useUi } from '../stores/ui'
import { formatPassageRef } from '../utils/passageRef'
import { selectedScripture, type SelectedText } from '../utils/textSelection'
import { placeSelectionPopover } from '../utils/selectionPopover'
import type { StrongsPayload } from '../services/api'
import StrongsCard from './StrongsCard.vue'

const props = defineProps<{
  root: HTMLElement | null
  simple?: boolean
  avoid?: HTMLElement | null
  wordStudy?: { key: string | null; entry: StrongsPayload | null; error: string | null; loading: boolean }
}>()
const emit = defineEmits<{
  note: [reference: string, quote: string]
  wordStudy: [keys: string[]]
  open: []
  clearWordStudy: []
}>()
const reader = useReader()
const ui = useUi()
const chosen = ref<SelectedText | null>(null)
const placement = ref<ReturnType<typeof placeSelectionPopover>>(null)
const studying = ref(false)
const toolbar = ref<HTMLElement | null>(null)
let dismissedRange: Range | null = null
let activeRange: Range | null = null
let wordAnchor: HTMLElement | null = null
let resizeObserver: ResizeObserver | null = null
const reference = computed(() => chosen.value ? formatPassageRef({
  book: reader.bookName, chapter: reader.chapter, moduleName: reader.moduleName,
  verseStart: chosen.value.verseStart, verseEnd: chosen.value.verseEnd
}) : '')

function dismiss() {
  const selection = window.getSelection()
  dismissedRange = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
  chosen.value = null
  activeRange = null
  wordAnchor = null
  placement.value = null
  studying.value = false
  emit('clearWordStudy')
}
function position() {
  if (!chosen.value || !activeRange || !props.root || !toolbar.value) return
  const column = props.root.getBoundingClientRect()
  const toolbarHeight = toolbar.value.scrollHeight + toolbar.value.offsetHeight - toolbar.value.clientHeight
  placement.value = placeSelectionPopover(activeRange.getBoundingClientRect(),
    { width: 280, height: Math.max(52, toolbarHeight) },
    { left: Math.max(8, column.left), right: Math.min(window.innerWidth - 8, column.right),
      top: 8, bottom: window.innerHeight - 8 },
    props.avoid ? [props.avoid.getBoundingClientRect()] : [])
}
function update(event: Event) {
  if (event instanceof KeyboardEvent && event.key === 'Escape') return
  // Keyboard focus may collapse the native range on a toolbar button. Keep its snapshot
  // only while interacting with the toolbar; never retain a range from another passage.
  if (toolbar.value?.contains(document.activeElement)) return
  const next = props.root && selectedScripture(props.root, window.getSelection())
  // Direct taps do not create a native range. Their keyup/selectionchange events
  // must not close the result immediately after Enter or Space opens it.
  if (!next && wordAnchor?.isConnected && window.getSelection()?.isCollapsed) return
  if (!next || reader.loadingChapter || reader.error) { dismiss(); return }
  const range = window.getSelection()!.getRangeAt(0)
  if (dismissedRange && range.startContainer === dismissedRange.startContainer
    && range.endContainer === dismissedRange.endContainer
    && range.startOffset === dismissedRange.startOffset && range.endOffset === dismissedRange.endOffset) return
  if (JSON.stringify(next) !== JSON.stringify(chosen.value)) {
    studying.value = false
    emit('clearWordStudy')
  }
  chosen.value = next
  wordAnchor = null
  activeRange = range.cloneRange()
  void nextTick(position)
  emit('open')
}
function onKey(event: KeyboardEvent) { if (event.key === 'Escape') dismiss() }
function onPointer(event: PointerEvent) {
  if (toolbar.value?.contains(event.target as Node)) return
  dismiss()
}
function onScroll(event: Event) {
  if (event.target instanceof Node && toolbar.value?.contains(event.target)) return
  dismiss()
}
function study(keys: string[]) {
  studying.value = true
  emit('wordStudy', keys)
}

// A direct tagged-word tap uses the same anchored surface as a native text selection.
// Snapshot the word without changing the browser range, verse selection, focus, or scroll.
function openWord(verse: number, keys: string[], target: HTMLElement) {
  if (!props.root?.contains(target) || reader.loadingChapter || reader.error) return
  dismiss()
  const range = document.createRange()
  range.selectNodeContents(target)
  activeRange = range
  wordAnchor = target
  chosen.value = {
    text: target.textContent?.trim() ?? '', verseStart: verse, verseEnd: verse,
    words: keys.map((key) => ({ key, text: target.textContent?.trim() ?? '' }))
  }
  emit('open')
  study(keys)
  void nextTick(position)
}
defineExpose({ openWord, isOpen: computed(() => chosen.value !== null) })
function note() {
  const selected = chosen.value
  const ref = reference.value
  // Dismiss before the Note handler moves focus and collapses the native range.
  dismiss()
  if (selected) emit('note', ref, selected.text)
}
function related() {
  if (chosen.value) ui.findRelated(chosen.value.text)
  dismiss()
}

// Invalidate synchronously, before Vue patches reused verse nodes during navigation.
watch(() => [reader.moduleName, reader.book, reader.chapter, reader.data, reader.loadingChapter, reader.error], dismiss, { flush: 'sync' })
function observeLayout() {
  resizeObserver?.disconnect()
  for (const element of [toolbar.value, props.root, props.avoid]) {
    if (element) resizeObserver?.observe(element)
  }
  void nextTick(position)
}
watch(() => [toolbar.value, props.root, props.avoid], observeLayout, { flush: 'post' })
watch(() => [studying.value, props.wordStudy], () => { void nextTick(position) })
onMounted(() => {
  resizeObserver = new ResizeObserver(position)
  observeLayout()
  document.addEventListener('selectionchange', update)
  document.addEventListener('pointerup', update)
  document.addEventListener('keyup', update)
  document.addEventListener('pointerdown', onPointer)
  document.addEventListener('keydown', onKey)
  document.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', dismiss)
})
onUnmounted(() => {
  resizeObserver?.disconnect()
  document.removeEventListener('selectionchange', update)
  document.removeEventListener('pointerup', update)
  document.removeEventListener('keyup', update)
  document.removeEventListener('pointerdown', onPointer)
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('scroll', onScroll, true)
  window.removeEventListener('resize', dismiss)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="chosen"
      ref="toolbar"
      class="text-selection-actions"
      :class="{ simple }"
      role="group"
      aria-label="Selected text actions"
      :style="placement ? {
        left: `${placement.left}px`, top: `${placement.top}px`,
        width: `${placement.width}px`, maxHeight: `${placement.maxHeight}px`
      } : { visibility: 'hidden' }"
    >
      <div class="actions">
        <button
          v-if="!simple"
          type="button"
          @click="related"
        >
          Find related
        </button>
        <button
          v-if="!simple"
          type="button"
          :aria-expanded="studying"
          @click="chosen.words.length === 1 ? study([chosen.words[0]!.key]) : studying = !studying"
        >
          Word study
        </button>
        <button
          type="button"
          @click="note"
        >
          Note
        </button>
      </div>
      <button
        v-if="studying && !simple"
        type="button"
        class="close-study"
        aria-label="Close word study"
        @click="dismiss"
      >
        Close
      </button>
      <template v-if="studying && !simple">
        <p
          v-if="wordStudy?.key"
          class="lookup-key"
        >
          Strong’s lexicon · {{ wordStudy.key }}
        </p>
        <p
          v-if="wordStudy?.loading"
          role="status"
        >
          Looking up…
        </p>
        <p
          v-else-if="wordStudy?.error"
          role="alert"
        >
          {{ wordStudy.error }}
        </p>
        <StrongsCard
          v-else-if="wordStudy?.entry"
          :entry="wordStudy.entry"
          class="lookup-result"
        />
        <p
          v-if="!chosen.words.length"
          role="status"
        >
          No Strong’s tags for this selection in {{ reader.moduleName }}. Choose a tagged word in this passage, or try another translation.
        </p>
        <div
          v-else-if="chosen.words.length > 1"
          class="words"
          aria-label="Choose a word to study"
        >
          <button
            v-for="word in chosen.words"
            :key="word.key"
            type="button"
            @click="study([word.key])"
          >
            {{ word.text }} · {{ word.key }}
          </button>
        </div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.text-selection-actions {
  box-sizing: border-box;
  position: fixed;
  z-index: 65;
  width: 280px;
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px);
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 4px;
  background: var(--card);
  color: var(--ink);
  box-shadow: 0 4px 20px #0003;
}
.actions { display: flex; }
.close-study { display: block; margin-left: auto; }
button {
  flex: 1;
  min-height: 44px;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
}
.simple button { min-width: 44px; font-size: 16px; }
button:hover { background: var(--paper); }
.lookup-result { padding: 8px; font-size: 13px; overflow-wrap: anywhere; }
.lookup-key { font-weight: 600; }
p { margin: 8px; font-size: 12px; }
.words { display: flex; flex-wrap: wrap; }
</style>
