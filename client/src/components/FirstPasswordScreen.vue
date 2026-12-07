<script setup lang="ts">
import { ref } from 'vue'
import { ApiError } from '../services/api'
import { useAuth } from '../stores/auth'
import FirstSignInLayout from './FirstSignInLayout.vue'

const auth = useAuth()
const currentPassword = ref('')
const newPassword = ref('')
const confirmation = ref('')
const showPasswords = ref(false)
const busy = ref(false)
const error = ref('')

async function submit() {
  if (busy.value) return
  error.value = ''
  if (!currentPassword.value) {
    error.value = 'Enter your temporary password.'
    return
  }
  if (newPassword.value.length < 12 || newPassword.value.length > 256) {
    error.value = 'Use between 12 and 256 characters for your new password.'
    return
  }
  if (newPassword.value !== confirmation.value) {
    error.value = 'The new passwords do not match.'
    return
  }
  busy.value = true
  try {
    await auth.changePassword(currentPassword.value, newPassword.value)
  } catch (caught) {
    error.value = caught instanceof ApiError ? caught.message : 'Could not save your new password. Try again.'
  } finally {
    busy.value = false
  }
}

async function signOut() {
  busy.value = true
  await auth.logout()
}
</script>

<template>
  <FirstSignInLayout title="Choose a new password">
    <p>Use the temporary password you signed in with, then choose a new one.</p>
    <form
      novalidate
      @submit.prevent="submit"
    >
      <label>
        Temporary password
        <input
          v-model="currentPassword"
          :type="showPasswords ? 'text' : 'password'"
          required
          autocomplete="current-password"
          :disabled="busy"
        >
      </label>
      <label>
        New password
        <input
          v-model="newPassword"
          :type="showPasswords ? 'text' : 'password'"
          required
          autocomplete="new-password"
          minlength="12"
          maxlength="256"
          aria-describedby="first-password-length"
          :disabled="busy"
        >
      </label>
      <p id="first-password-length">
        Use at least 12 characters.
      </p>
      <label>
        Confirm new password
        <input
          v-model="confirmation"
          :type="showPasswords ? 'text' : 'password'"
          required
          autocomplete="new-password"
          :disabled="busy"
        >
      </label>
      <button
        type="button"
        :disabled="busy"
        @click="showPasswords = !showPasswords"
      >
        {{ showPasswords ? 'Hide passwords' : 'Show passwords' }}
      </button>
      <p
        v-if="error"
        role="alert"
      >
        {{ error }}
      </p>
      <button
        class="primary"
        type="submit"
        :disabled="busy"
      >
        {{ busy ? 'Please wait…' : 'Save new password' }}
      </button>
    </form>
    <button
      class="sign-out"
      type="button"
      :disabled="busy"
      @click="signOut"
    >
      Sign out
    </button>
  </FirstSignInLayout>
</template>

<style scoped>
form, label { display: grid; gap: 4px; }
form { gap: 12px; justify-items: stretch; }
form > p { margin: 0; }
label { font-weight: 600; }
label:has(+ #first-password-length) { margin-bottom: -8px; }
.sign-out { margin-top: 12px; }
</style>
