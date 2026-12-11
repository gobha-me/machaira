<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'

const props = defineProps<{ title: string; step?: number }>()
const heading = ref<HTMLHeadingElement | null>(null)

function focusHeading() {
  heading.value?.focus()
}
onMounted(focusHeading)
watch(() => props.title, focusHeading, { flush: 'post' })
</script>

<template>
  <main class="first-sign-in">
    <section
      class="first-sign-in-card"
      :class="{ 'font-comparison-step': step === 2 }"
    >
      <p
        v-if="step"
        id="first-sign-in-step"
        class="step-number"
      >
        Step {{ step }} of 3
      </p>
      <h1
        ref="heading"
        tabindex="-1"
        :aria-describedby="step ? 'first-sign-in-step' : undefined"
      >
        {{ title }}
      </h1>
      <slot />
    </section>
  </main>
</template>

<style scoped>
.first-sign-in {
  min-height: 100dvh;
  display: grid;
  justify-items: center;
  align-items: start;
  padding: clamp(12px, 4vw, 32px);
  background: var(--paper);
  color: var(--ink);
}
.first-sign-in-card {
  width: min(100%, 480px);
  padding: clamp(16px, 5vw, 32px);
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--card);
  line-height: 1.5;
}
@media (min-width: 640px) {
  .font-comparison-step { width: min(100%, 640px); }
}
h1 {
  margin: 0 0 12px;
  font-size: clamp(26px, 6vw, 32px);
  line-height: 1.2;
}
h1:focus { outline: none; }
.step-number { margin: 0 0 8px; color: var(--muted); }
.first-sign-in-card :deep(p) { margin: 0 0 12px; }
.first-sign-in-card :deep(button),
.first-sign-in-card :deep(input),
.first-sign-in-card :deep(select) {
  min-height: 44px;
  min-width: 44px;
  max-width: 100%;
  font: inherit;
  accent-color: var(--accent);
}
.first-sign-in-card :deep(button),
.first-sign-in-card :deep(input:not([type="checkbox"]):not([type="range"])),
.first-sign-in-card :deep(select) {
  border: 1px solid var(--muted);
  border-radius: 8px;
  padding: 8px 12px;
  color: var(--ink);
  background: var(--paper);
}
.first-sign-in-card :deep(button) { cursor: pointer; }
.first-sign-in-card :deep(button:disabled) { opacity: 0.65; cursor: default; }
.first-sign-in-card :deep(:is(button, input, select):focus-visible) {
  outline: 2px solid var(--ink);
  outline-offset: 3px;
}
.first-sign-in-card :deep(.primary) {
  width: 100%;
  background: var(--ink);
  border-color: var(--ink);
  color: var(--card);
  font-weight: 700;
}
.first-sign-in-card :deep([role="alert"]) { font-weight: 600; }
</style>
