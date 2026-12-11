<script setup lang="ts">
import type { ReaderFont } from '@machaira/scripture'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { availableBrowserVoices, createReadAloudController } from '../composables/useReadAloud'
import { useAuth } from '../stores/auth'
import { useLibrary } from '../stores/library'
import { useReader } from '../stores/reader'
import { useSettings, type SetupPreferences } from '../stores/settings'
import { TEXT_SCALE_MAX, TEXT_SCALE_MIN, TEXT_SCALE_STEP } from '../theme'
import FirstSignInLayout from './FirstSignInLayout.vue'
import ReaderFontPicker from './ui/ReaderFontPicker.vue'
import SimpleModeSwitch from './ui/SimpleModeSwitch.vue'
import { readerFontFamily } from '../readerFonts'

const TITLES = ['Which Bible translation?', 'Text size and font', 'Which read-aloud voice?']
const SAMPLE = 'Your word is a lamp to my feet, and a light for my path.'
const auth = useAuth()
const library = useLibrary()
const reader = useReader()
const settings = useSettings()
const step = ref(1)
const busy = ref(false)
const error = ref('')
const translation = ref('')
const chosenSimpleMode = ref<boolean | null>(null)
const simpleMode = computed({
  get: () => chosenSimpleMode.value ?? settings.simpleMode,
  set: (value: boolean) => { chosenSimpleMode.value = value }
})
const chosenScale = ref<number | null>(null)
const chosenSpacing = ref<boolean | null>(null)
const chosenFont = ref<ReaderFont | null | undefined>(undefined)
const voice = ref('')
const voices = ref<SpeechSynthesisVoice[]>([])
const textScale = computed({
  get: () => chosenScale.value ?? settings.textScale,
  set: (value: number) => { chosenScale.value = value }
})
const extraSpacing = computed({
  get: () => chosenSpacing.value ?? settings.extraSpacing,
  set: (value: boolean) => { chosenSpacing.value = value }
})
const font = computed({
  get: () => chosenFont.value === undefined ? settings.readerFont ?? null : chosenFont.value,
  set: (value: ReaderFont | null) => { chosenFont.value = value }
})
const sizeLabel = computed(() => `${Math.round(textScale.value * 100)}%`)
const defaultTranslation = computed(() =>
  reader.installedBibles.find((bible) => bible.name === reader.effectiveDefaultModule)?.label
)
const sample = createReadAloudController({
  verses: () => [{ n: 1, text: SAMPLE }],
  startVerse: () => 1,
  config: () => ({ order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4 }),
  browserVoice: () => voice.value || null
})
const { active, completed, error: sampleError, supported } = sample

function loadVoices() {
  voices.value = [...new Map(availableBrowserVoices().map((item) => [item.voiceURI, item])).values()]
}

onMounted(() => {
  void library.load()
  void settings.restore()
  loadVoices()
  window.speechSynthesis?.addEventListener?.('voiceschanged', loadVoices)
})
onBeforeUnmount(() => {
  window.speechSynthesis?.removeEventListener?.('voiceschanged', loadVoices)
  sample.stop()
})

function back() {
  sample.stop()
  error.value = ''
  step.value -= 1
}

async function next(skip = false) {
  if (busy.value) return
  error.value = ''
  if (step.value === 1 && skip) translation.value = ''
  if (step.value === 2 && skip) {
    chosenScale.value = null
    chosenSpacing.value = null
    chosenFont.value = undefined
  }
  if (step.value < 3) {
    step.value += 1
    return
  }
  if (skip) voice.value = ''
  sample.stop()
  const choices: SetupPreferences = {}
  if (chosenSimpleMode.value !== null) choices.simpleMode = chosenSimpleMode.value
  if (translation.value) choices.defaultModuleName = translation.value
  if (chosenScale.value !== null) choices.textScale = chosenScale.value
  if (chosenSpacing.value !== null) choices.extraSpacing = chosenSpacing.value
  if (chosenFont.value !== undefined) choices.readerFont = chosenFont.value
  if (voice.value) choices.browserVoiceURI = voice.value

  busy.value = true
  try {
    if (await settings.saveSetupPreferences(choices)) await auth.completeSetup()
  } catch {
    error.value = 'Could not finish setup. Try again.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <FirstSignInLayout
    :step="step"
    :title="TITLES[step - 1]!"
  >
    <form @submit.prevent="next()">
      <template v-if="step === 1">
        <SimpleModeSwitch v-model="simpleMode" />
        <p>Keep just Read, Listen and Notes in navigation. You can change this anytime in Settings.</p>
        <p>Choose the Bible you want to read.</p>
        <p
          v-if="library.loading"
          role="status"
        >
          Loading translations…
        </p>
        <template v-else-if="library.error">
          <p role="alert">
            Could not load translations. You can try again or skip.
          </p>
          <button
            type="button"
            @click="library.load()"
          >
            Try again
          </button>
        </template>
        <div
          v-else-if="reader.installedBibles.length"
          class="field"
        >
          <label for="setup-translation">Bible translation</label>
          <select
            id="setup-translation"
            v-model="translation"
          >
            <option value="">
              Use the site default{{ defaultTranslation ? ` (${defaultTranslation})` : '' }}
            </option>
            <option
              v-for="bible in reader.installedBibles"
              :key="bible.name"
              :value="bible.name"
            >
              {{ bible.label }}
            </option>
          </select>
        </div>
        <p v-else>
          There are no Bibles available yet. You can skip this step.
        </p>
      </template>

      <template v-else-if="step === 2">
        <div class="text-controls">
          <label>
            Text size
            <span aria-hidden="true">{{ sizeLabel }}</span>
            <input
              v-model.number="textScale"
              type="range"
              :min="TEXT_SCALE_MIN"
              :max="TEXT_SCALE_MAX"
              :step="TEXT_SCALE_STEP"
              :aria-valuetext="sizeLabel"
            >
          </label>
          <label class="spacing-choice">
            <input
              v-model="extraSpacing"
              type="checkbox"
            >
            Extra spacing between letters and words
          </label>
        </div>
        <figure>
          <blockquote
            class="serif"
            :style="{
              fontSize: `${20 * textScale}px`,
              fontFamily: readerFontFamily(font),
              lineHeight: settings.lineHeight,
              letterSpacing: extraSpacing ? '0.03em' : undefined,
              wordSpacing: extraSpacing ? '0.12em' : undefined
            }"
          >
            {{ SAMPLE }}
          </blockquote>
          <figcaption>Psalm 119:105</figcaption>
        </figure>
        <ReaderFontPicker v-model="font" />
      </template>

      <template v-else>
        <p>Choose a voice from this device or keep the site default.</p>
        <div
          v-if="voices.length"
          class="field"
        >
          <label for="setup-voice">Read-aloud voice</label>
          <select
            id="setup-voice"
            v-model="voice"
            :disabled="busy"
            @change="sample.stop"
          >
            <option value="">
              Keep the site default
            </option>
            <option
              v-for="item in voices"
              :key="item.voiceURI"
              :value="item.voiceURI"
            >
              {{ item.name }} ({{ item.lang }})
            </option>
          </select>
        </div>
        <p v-else>
          This device hasn't listed any voices. You can keep the site default.
        </p>
        <p v-if="supported && !voice">
          The sample uses this device's default voice.
        </p>
        <button
          v-if="supported"
          type="button"
          :disabled="busy"
          @click="active && !completed && !sampleError ? sample.stop() : sample.start()"
        >
          {{ active && !completed && !sampleError ? 'Stop sample' : 'Try it' }}
        </button>
        <p
          v-if="sampleError"
          role="alert"
        >
          Could not play the sample. You can still continue.
        </p>
        <p
          v-else-if="completed"
          role="status"
        >
          Sample finished.
        </p>
      </template>

      <p
        v-if="error"
        role="alert"
      >
        {{ error }}
      </p>
      <button
        class="primary"
        type="submit"
        :disabled="busy || (step === 1 && library.loading)"
      >
        {{ busy ? 'Finishing…' : step === 3 ? 'Finish and read' : 'Next' }}
      </button>
      <div class="other-actions">
        <button
          v-if="step > 1"
          type="button"
          :disabled="busy"
          @click="back"
        >
          Back
        </button>
        <button
          type="button"
          :disabled="busy"
          @click="next(true)"
        >
          Skip
        </button>
      </div>
    </form>
  </FirstSignInLayout>
</template>

<style scoped>
form, label, .field, .text-controls { display: grid; gap: 6px; }
form { gap: 12px; }
form > p { margin: 0; }
label { font-weight: 600; }
.spacing-choice {
  display: flex;
  align-items: center;
  gap: 12px;
}
.spacing-choice input { margin: 0; }
figure {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
blockquote { margin: 0; }
figcaption { margin-top: 4px; color: var(--muted); }
.other-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.other-actions button { flex: 1; }
</style>
