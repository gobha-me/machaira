<script setup lang="ts">
import type { SpokenWordFragment } from '../utils/spokenWordRange'

defineProps<{ fragment: SpokenWordFragment }>()
</script>

<template>
  {{ fragment.before }}<span class="read-aloud-word">{{ fragment.word }}</span>{{ fragment.after }}
</template>
