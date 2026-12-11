<script setup lang="ts">
defineProps<{ modelValue: boolean; disabled?: boolean }>()
defineEmits<{ 'update:modelValue': [value: boolean] }>()
</script>

<template>
  <button
    type="button"
    class="simple-switch"
    role="switch"
    aria-label="Simple mode"
    :aria-checked="modelValue"
    :disabled="disabled"
    @click="$emit('update:modelValue', !modelValue)"
  >
    <span>Simple mode</span>
    <span
      class="state"
      :class="{ on: modelValue }"
    >{{ modelValue ? 'On' : 'Off' }}</span>
  </button>
</template>

<style scoped>
.simple-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  min-width: 44px;
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--muted);
  border-radius: 8px;
  background: var(--card);
  color: var(--ink);
  font: inherit;
  font-size: 16px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.state {
  border-radius: 6px;
  padding: 4px 10px;
  background: var(--soft);
  color: var(--ink);
}
.state.on { background: var(--accent); color: var(--on-accent); }
.simple-switch:disabled { opacity: 0.65; cursor: default; }
</style>
