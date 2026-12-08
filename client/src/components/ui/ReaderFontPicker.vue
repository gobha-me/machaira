<script setup lang="ts">
import type { ReaderFont } from '@machaira/scripture'
import { READER_FONTS } from '../../readerFonts'

defineProps<{ modelValue: ReaderFont | null }>()
defineEmits<{ 'update:modelValue': [value: ReaderFont | null] }>()
</script>

<template>
  <div
    class="font-options"
    role="group"
    aria-label="Reader font"
  >
    <button
      v-for="option in READER_FONTS"
      :key="option.value ?? 'default'"
      type="button"
      :aria-pressed="modelValue === option.value"
      @click="$emit('update:modelValue', option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>

<style scoped>
.font-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}
.font-options button {
  min-height: 44px;
  min-width: 44px;
  padding: 8px;
  border: 1px solid var(--muted);
  border-radius: 8px;
  background: var(--paper);
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  line-height: 1.3;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.font-options button[aria-pressed="true"] {
  border-color: var(--ink);
  background: var(--ink);
  color: var(--paper);
  font-weight: 650;
}
</style>
