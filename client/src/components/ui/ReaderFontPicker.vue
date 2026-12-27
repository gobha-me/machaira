<script setup lang="ts">
import type { ReaderFont } from '@machaira/scripture'
import { computed, onBeforeUnmount, useId, watch } from 'vue'
import type { TtsConfig } from '../../services/api'
import { createReadAloudController, readAloudConfig } from '../../composables/useReadAloud'
import { READER_FONTS, READER_FONT_SAMPLE, readerFontFamily } from '../../readerFonts'

const props = defineProps<{
  modelValue: ReaderFont | null
  textScale: number
  lineHeight: number
  extraSpacing: boolean
  browserVoice: string | null
  ttsConfig?: TtsConfig | null
}>()
defineEmits<{ 'update:modelValue': [value: ReaderFont | null] }>()
const pickerId = useId()
const options = READER_FONTS.map(option => ({ ...option, id: `${pickerId}-${option.value ?? 'default'}` }))

const sample = createReadAloudController({
  verses: () => [{ n: 1, text: READER_FONT_SAMPLE }],
  startVerse: () => 1,
  config: (): TtsConfig => {
    // First setup has only the device voice selected in the wizard.
    if (!props.ttsConfig) {
      return { order: props.ttsConfig === null ? [] : ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4 }
    }
    const config = readAloudConfig(props.ttsConfig, props.browserVoice)
    if (!config.order.length || config.order.includes('browser')) return config
    return { ...config, order: [...config.order, 'browser'] }
  },
  browserVoice: () => props.browserVoice
})
const { active, completed, error, supported, needsAudioGesture } = sample
const playingSample = computed(() => active.value && !completed.value && !error.value)
function stopSample() {
  if (active.value) sample.stop()
}
watch(() => props.ttsConfig, stopSample, { deep: true })
onBeforeUnmount(stopSample)
</script>

<template>
  <div class="font-comparison">
    <div class="sample-intro">
      Choose a font by selecting its sample (Psalm 119:105).
    </div>
    <button
      class="hear-verse"
      type="button"
      :disabled="!supported"
      @click="playingSample ? sample.stop() : sample.start()"
    >
      {{ playingSample ? 'Stop sample' : 'Hear this verse' }}
    </button>
    <button
      v-if="needsAudioGesture"
      class="hear-verse"
      type="button"
      @click="sample.recoverAudio"
    >
      Resume sample
    </button>
    <div
      v-if="!supported"
      class="sample-status"
    >
      {{ ttsConfig === null ? 'Read-aloud options have not loaded.' : 'Read-aloud is unavailable on this device.' }}
    </div>
    <div
      v-else-if="error"
      class="sample-status"
      role="alert"
    >
      Could not play the sample. You can still choose a font.
    </div>
    <div
      v-else-if="completed"
      class="sample-status"
      role="status"
    >
      Sample finished.
    </div>
    <div
      class="font-options"
      role="group"
      aria-label="Reader font"
    >
      <div
        v-for="option in options"
        :key="option.id"
        class="font-option"
      >
        <button
          type="button"
          :aria-label="option.label"
          :aria-describedby="`${option.id}-sample`"
          :aria-pressed="modelValue === option.value"
          @click="$emit('update:modelValue', option.value)"
        />
        <span
          class="font-heading"
          aria-hidden="true"
        >
          <span class="font-name">{{ option.label }}</span>
          <strong
            v-if="modelValue === option.value"
            class="selected-badge"
          >
            <span>✓</span> <span>Selected</span>
          </strong>
        </span>
        <span
          :id="`${option.id}-sample`"
          class="font-sample"
          aria-hidden="true"
          :style="{
            fontFamily: readerFontFamily(option.value),
            fontSize: `${20 * textScale}px`,
            lineHeight,
            letterSpacing: extraSpacing ? '0.03em' : undefined,
            wordSpacing: extraSpacing ? '0.12em' : undefined
          }"
        >{{ READER_FONT_SAMPLE }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.font-comparison {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.sample-intro, .sample-status {
  font-size: 1rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.font-options {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  width: 100%;
}
@media (min-width: 640px) {
  .font-options { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.font-option, .hear-verse {
  min-height: 44px;
  min-width: 44px;
  padding: 10px;
  border-radius: 8px;
  background: var(--paper);
  color: var(--ink);
  font: inherit;
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  box-sizing: border-box;
}
.hear-verse {
  justify-self: start;
  border: 1px solid var(--muted);
  cursor: pointer;
  font-weight: 700;
}
.hear-verse:disabled {
  cursor: default;
}
.font-option {
  padding: 11px;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  text-align: left;
}
/* The full-card button is labelled by the font name. The verse is its description. */
.font-option button {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 1px solid var(--muted);
  border-radius: inherit;
  background: transparent;
  padding: 0;
  cursor: pointer;
}
.font-option button[aria-pressed="true"] {
  border: 2px solid var(--ink);
}
.font-option button:focus-visible, .hear-verse:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 2px;
}
.font-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
}
.font-name { font-size: 1rem; font-weight: 600; }
.selected-badge { font-weight: 700; }
.font-sample {
  display: block;
  font-weight: 400;
  text-align: left;
}
</style>
