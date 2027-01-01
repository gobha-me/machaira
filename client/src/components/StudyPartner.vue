<script setup lang="ts">
import type { ScriptureTarget } from '@machaira/scripture'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { routerKey } from 'vue-router'
import { useAuth } from '../stores/auth'
import { useAiProvider } from '../stores/aiProvider'
import { useChatConversations } from '../stores/chatConversations'
import { useSettings } from '../stores/settings'
import { useReader } from '../stores/reader'
import { useUi } from '../stores/ui'
import type { ChatMessage } from '../services/api'
import MarkdownContent from './MarkdownContent.vue'
import VoiceInputButton from './VoiceInputButton.vue'
import { useReducedMotion } from '../composables/useReducedMotion'
import { useCitationVerification } from '../composables/useCitationVerification'
import { fitCitationTargets } from './studyPartnerCitationTargets'

const props = defineProps<{
  passage: { reference: string; module: string; content: string }
  closable?: boolean
}>()
const emit = defineEmits<{ close: []; 'reference-opened': [] }>()

const aiProvider = useAiProvider()
const auth = useAuth()
const memberUnavailable = computed(() => !aiProvider.available && !auth.isAdmin)
const chats = useChatConversations()
const settings = useSettings()
const reducedMotion = useReducedMotion()
const reader = useReader()
const router = inject(routerKey, null)
const ui = useUi()
function openProviderSettings() {
  // On phones the drawer is modal; dismiss it so the target Settings field is
  // reachable, then navigate to the specific section rather than the page top.
  if (props.closable) emit('close')
  ui.openStudyPartnerSettings()
}
const partnerEl = ref<HTMLElement | null>(null)
const bodyEl = ref<HTMLElement | null>(null)
const messagesEl = ref<HTMLElement | null>(null)
const historyOpen = ref(false)
const renamingId = ref<string | null>(null)
const renameDraft = ref('')
const copyFeedback = ref<Record<string, { kind: 'success' | 'error'; text: string }>>({})
const referenceErrors = ref<Record<string, string>>({})
let latestReferenceAttempt = 0

const messages = computed(() => chats.current?.messages ?? [])
const verifyReference = useCitationVerification(messages)
let pinnedToBottom = true
let bodyResizeObserver: ResizeObserver | undefined

function trackScroll(): void {
  const body = bodyEl.value
  // A hidden mobile pane has no geometry; keep its previous reading position.
  if (!body || body.clientHeight === 0) return
  pinnedToBottom = body.scrollHeight - body.clientHeight - body.scrollTop <= 24
}

function followBottom(): void {
  const body = bodyEl.value
  if (pinnedToBottom && body && body.clientHeight > 0) body.scrollTop = body.scrollHeight
}

onMounted(() => {
  followBottom()
  // Also follow when a hidden mobile pane opens, or the composer viewport resizes.
  bodyResizeObserver = new ResizeObserver(followBottom)
  if (bodyEl.value) bodyResizeObserver.observe(bodyEl.value)
})
onBeforeUnmount(() => bodyResizeObserver?.disconnect())

watch(messagesEl, (list, _, onCleanup) => {
  if (!list) return
  const mobile = window.matchMedia('(max-width: 768px)')
  let frame = 0
  const schedule = () => {
    if (!mobile.matches || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (mobile.matches) fitCitationTargets(list)
    })
  }
  const resize = new ResizeObserver(schedule)
  resize.observe(list)
  const content = new MutationObserver(schedule)
  content.observe(list, { childList: true, subtree: true, characterData: true })
  mobile.addEventListener('change', schedule)
  document.fonts?.addEventListener('loadingdone', schedule)
  schedule()
  onCleanup(() => {
    cancelAnimationFrame(frame)
    resize.disconnect()
    content.disconnect()
    mobile.removeEventListener('change', schedule)
    document.fonts?.removeEventListener('loadingdone', schedule)
  })
})

watch(
  [() => chats.activeId, () => messages.value.map((item) => `${item.id}:${item.content.length}:${item.status}`).join('|')],
  async ([id], [previousId]) => {
    if (id !== previousId) pinnedToBottom = true
    await nextTick()
    followBottom()
  }
)

function relativeDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function contextBefore(index: number): ChatMessage['passage'] {
  const current = messages.value[index]
  if (current.role !== 'user' || !current.passage) return null
  const prior = messages.value.slice(0, index).reverse().find((item) => item.role === 'user')
  if (!prior?.passage
    || prior.passage.reference !== current.passage.reference
    || prior.passage.module !== current.passage.module) return current.passage
  return null
}

function retryable(message: ChatMessage, index: number): boolean {
  if (message.role !== 'assistant'
    || (message.status !== 'failed' && message.status !== 'interrupted')
    || !message.replyToMessageId) return false
  const latestUser = [...messages.value].reverse().find((item) => item.role === 'user')
  if (latestUser?.id !== message.replyToMessageId) return false
  return !messages.value.slice(index + 1).some((item) => (
    item.role === 'assistant'
    && item.replyToMessageId === message.replyToMessageId
  ))
}

async function send(): Promise<void> {
  await chats.send(props.passage, {
    alwaysCite: settings.alwaysCite,
    drawApocrypha: settings.drawApocrypha
  })
}

async function retry(message: ChatMessage): Promise<void> {
  await chats.retry(message.id, {
    alwaysCite: settings.alwaysCite,
    drawApocrypha: settings.drawApocrypha
  })
}

async function selectConversation(id: string): Promise<void> {
  await chats.select(id).catch(() => undefined)
  if (!chats.error) historyOpen.value = false
}

function newConversation(): void {
  chats.newChat()
  historyOpen.value = false
}

function beginRename(id: string, title: string): void {
  renamingId.value = id
  renameDraft.value = title
}

async function saveRename(id: string): Promise<void> {
  const title = renameDraft.value.trim()
  if (!title) return
  await chats.rename(id, title)
  if (!chats.error) renamingId.value = null
}

async function removeConversation(id: string, title: string): Promise<void> {
  if (!window.confirm(`Delete “${title}” and its full transcript?`)) return
  await chats.remove(id)
}

async function copyResponse(message: ChatMessage): Promise<void> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable')
    await navigator.clipboard.writeText(message.content)
    copyFeedback.value = {
      ...copyFeedback.value,
      [message.id]: { kind: 'success', text: 'Copied' }
    }
  } catch {
    copyFeedback.value = {
      ...copyFeedback.value,
      [message.id]: { kind: 'error', text: 'Copy failed' }
    }
  }
}

async function openScripture(messageId: string, target: ScriptureTarget): Promise<void> {
  const focus = document.activeElement
  const attempt = ++latestReferenceAttempt
  const route = router?.currentRoute.value
  // Back can revisit the same URL while the drawer stays mounted.
  const onSourceRoute = () => router?.currentRoute.value === route
  const result = await reader.openAvailableRef(target, 'reference', onSourceRoute)
  if ('superseded' in result || !onSourceRoute() || (!result.ok && attempt !== latestReferenceAttempt)) return
  const next = { ...referenceErrors.value }
  if (result.ok) {
    delete next[messageId]
    if (ui.screen !== 'study') ui.go('read')
    if (focus && !focus.isConnected && document.activeElement === document.body) {
      partnerEl.value?.focus({ preventScroll: true })
    }
    emit('reference-opened')
  } else next[messageId] = result.error
  referenceErrors.value = next
}
</script>

<template>
  <aside
    ref="partnerEl"
    class="partner"
    aria-labelledby="study-partner-title"
    tabindex="-1"
  >
    <div class="partner-topbar">
      <div class="mark" />
      <h2
        id="study-partner-title"
        class="ptitle"
      >
        Study partner
      </h2>
      <div class="spacer" />
      <div class="history-wrap">
        <button
          class="history-toggle"
          :disabled="chats.sending"
          :aria-expanded="historyOpen"
          aria-haspopup="menu"
          @click="historyOpen = !historyOpen"
        >
          History
        </button>
        <div
          v-if="historyOpen"
          class="history-menu"
          role="menu"
          aria-label="Conversation history"
        >
          <button
            class="new-chat"
            role="menuitem"
            @click="newConversation"
          >
            ＋ New Chat
          </button>
          <div
            v-if="!chats.list.length"
            class="history-empty"
          >
            No saved conversations yet.
          </div>
          <div
            v-for="conversation in chats.list"
            :key="conversation.id"
            class="history-item"
            :class="{ active: conversation.id === chats.activeId }"
          >
            <form
              v-if="renamingId === conversation.id"
              class="rename-form"
              @submit.prevent="saveRename(conversation.id)"
            >
              <input
                v-model="renameDraft"
                maxlength="120"
                aria-label="Conversation title"
              >
              <button
                type="submit"
                :disabled="!renameDraft.trim()"
              >
                Save
              </button>
              <button
                type="button"
                @click="renamingId = null"
              >
                Cancel
              </button>
            </form>
            <template v-else>
              <button
                class="history-select"
                role="menuitem"
                @click="selectConversation(conversation.id)"
              >
                <span>{{ conversation.title }}</span>
                <small>{{ relativeDate(conversation.updatedAt) }}</small>
              </button>
              <button
                class="history-action"
                title="Rename conversation"
                :aria-label="`Rename ${conversation.title}`"
                @click="beginRename(conversation.id, conversation.title)"
              >
                ✎
              </button>
              <button
                class="history-action danger"
                title="Delete conversation"
                :aria-label="`Delete ${conversation.title}`"
                @click="removeConversation(conversation.id, conversation.title)"
              >
                ×
              </button>
            </template>
          </div>
        </div>
      </div>
      <span class="availability">{{ aiProvider.available ? 'Available' : 'Unavailable' }}</span>
      <button
        v-if="closable"
        type="button"
        class="close-partner"
        aria-label="Close study partner"
        @click="emit('close')"
      >
        ×
      </button>
    </div>

    <p
      class="current-context"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {{ passage.content ? `Context · ${passage.reference} · ${passage.module}` : 'No passage context available. Open a passage to chat.' }}
    </p>

    <div
      ref="bodyEl"
      class="partner-body"
      :tabindex="memberUnavailable ? 0 : undefined"
      :role="memberUnavailable ? 'region' : undefined"
      :aria-label="memberUnavailable ? 'Study Partner status' : undefined"
      :class="{ chatting: messages.length }"
      @scroll="trackScroll"
    >
      <div
        v-if="aiProvider.loading && !aiProvider.ready"
        class="disabled-note"
      >
        <div class="dn-title serif">
          Connecting…
        </div>
      </div>
      <div
        v-else-if="!aiProvider.available"
        class="disabled-note"
      >
        <div class="dn-title serif">
          Study Partner is unavailable
        </div>
        <p v-if="auth.isAdmin">
          Connect a shared provider in Settings to enable chat for everyone.
        </p>
        <p v-else>
          An administrator needs to configure Study Partner.
        </p>
        <button
          v-if="auth.isAdmin"
          class="dn-btn"
          @click="openProviderSettings"
        >
          Open Settings →
        </button>
      </div>
      <div
        v-else-if="chats.loading"
        class="disabled-note"
      >
        <div class="dn-title serif">
          Loading conversation…
        </div>
      </div>
      <div
        v-else-if="!messages.length"
        class="disabled-note"
      >
        <div class="dn-title serif">
          Ask about this passage
        </div>
        <p
          v-if="passage.content"
          :title="`${passage.reference} · ${passage.module}`"
        >
          {{ passage.reference }} from {{ passage.module }} is included as context.
          Conversations are saved to your account.
        </p>
        <p
          v-if="chats.error"
          class="chat-error"
          role="alert"
        >
          {{ chats.error }}
        </p>
      </div>
      <div
        v-else
        ref="messagesEl"
        class="messages"
        aria-live="polite"
      >
        <template
          v-for="(message, index) in messages"
          :key="message.id"
        >
          <div
            v-if="contextBefore(index)"
            class="context-chip"
            :title="`Context · ${contextBefore(index)!.reference} · ${contextBefore(index)!.module}`"
          >
            Context · {{ contextBefore(index)!.reference }} · {{ contextBefore(index)!.module }}
          </div>
          <div
            class="message"
            :class="message.role"
          >
            <div class="message-head">
              <div class="message-role">
                {{ message.role === 'user' ? 'You' : 'Study partner' }}
              </div>
              <template v-if="message.role === 'assistant'">
                <button
                  class="copy-response"
                  type="button"
                  :disabled="!message.content"
                  :aria-label="`Copy response from ${message.createdAt ? new Date(message.createdAt).toLocaleString() : 'study partner'}`"
                  @click="copyResponse(message)"
                >
                  Copy
                </button>
                <span
                  v-if="copyFeedback[message.id]"
                  class="copy-feedback"
                  :class="copyFeedback[message.id].kind"
                  :role="copyFeedback[message.id].kind === 'error' ? 'alert' : 'status'"
                >{{ copyFeedback[message.id].text }}</span>
              </template>
            </div>
            <div
              v-if="message.role === 'user'"
              class="message-content plain-message"
            >
              {{ message.content }}
            </div>
            <div
              v-else
              class="message-content assistant-message"
            >
              <MarkdownContent
                v-if="message.content"
                :source="message.content"
                scripture-links
                :verify-reference="verifyReference"
                :citations="message.citations ?? []"
                @outside-citation="(index, label) => chats.warnOutsideCitation(message.id, index, label)"
                @open-scripture="openScripture(message.id, $event)"
              />
              <span
                v-if="message.status === 'streaming' && reducedMotion"
                class="stream-status"
                role="status"
              >Writing…</span>
              <span
                v-else-if="message.status === 'streaming'"
                class="stream-cursor"
              />
              <div
                v-if="referenceErrors[message.id]"
                class="reference-error"
                role="alert"
              >
                {{ referenceErrors[message.id] }}
              </div>
              <div
                v-if="message.status === 'failed' || message.status === 'interrupted'"
                class="message-status"
                role="status"
              >
                <span>{{ message.status === 'interrupted' ? 'Response interrupted.' : (message.error || 'Response failed.') }}</span>
                <button
                  v-if="retryable(message, index)"
                  :disabled="chats.sending || chats.loading"
                  @click="retry(message)"
                >
                  Retry
                </button>
              </div>
            </div>
          </div>
        </template>
        <div
          v-if="chats.error"
          class="chat-error"
          role="alert"
        >
          {{ chats.error }}
        </div>
      </div>
    </div>

    <form
      class="composer"
      @submit.prevent="send"
    >
      <input
        v-model="chats.draft"
        aria-label="Ask the study partner"
        :disabled="!aiProvider.available || chats.sending || chats.loading"
        :placeholder="aiProvider.available ? `Ask about ${passage.reference}` : 'Study Partner is unavailable'"
      >
      <VoiceInputButton
        v-model="chats.draft"
        label="study question"
        :disabled="!aiProvider.available || chats.sending || chats.loading"
      />
      <button
        v-if="chats.sending"
        type="button"
        class="send cancel"
        title="Stop response"
        aria-label="Stop response"
        @click="chats.stop"
      >
        ■
      </button>
      <button
        v-else
        type="submit"
        class="send"
        aria-label="Send question"
        :disabled="!aiProvider.available || chats.loading || !chats.draft.trim() || !passage.content"
      >
        →
      </button>
    </form>
  </aside>
</template>

<style scoped>
.partner { --partner-body-font-size: 1rem; width: clamp(320px, 40vw, 430px); min-height: 0; flex-shrink: 0; display: flex; flex-direction: column; background: var(--card); color: var(--ink); }
.partner button, .partner input { min-width: 44px; min-height: 44px; }
.partner-topbar { height: 58px; flex-shrink: 0; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 10px; padding: 0 16px; position: relative; }
.mark { width: 8px; height: 8px; background: var(--accent); transform: rotate(45deg); flex-shrink: 0; }
.ptitle { margin: 0; font-size: 14px; font-weight: 700; }
.close-partner { flex-shrink: 0; border: 0; background: none; color: var(--ink); font-size: 22px; cursor: pointer; }
.current-context { flex-shrink: 0; margin: 0; padding: 10px 16px; border-bottom: 1px solid var(--line); font-size: var(--partner-body-font-size); color: var(--muted); overflow-wrap: anywhere; }
.spacer { flex: 1; }
.availability { color: var(--muted); font-size: 10.5px; max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.history-wrap { position: relative; }
.history-toggle { border: 0; background: none; color: var(--muted); cursor: pointer; font-size: 11px; }
.history-toggle:disabled { opacity: .45; cursor: default; }
.history-menu { position: absolute; z-index: 20; top: calc(100% + 6px); right: 0; width: min(310px, 82vw); max-height: min(420px, 55dvh); overflow-y: auto; padding: 8px; border: 1px solid var(--line); border-radius: 10px; background: var(--paper); box-shadow: 0 16px 45px #0003; }
.new-chat { width: 100%; margin-bottom: 6px; padding: 9px 10px; border: 1px dashed var(--line); border-radius: 7px; background: none; color: var(--accent); font-weight: 600; cursor: pointer; text-align: left; }
.history-empty { padding: 12px 8px; color: var(--muted); font-size: var(--partner-body-font-size); }
.history-item { display: flex; align-items: center; border-radius: 7px; }
.history-item.active { background: var(--soft); }
.history-select { min-width: 0; flex: 1; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 9px 8px; border: 0; background: none; color: var(--ink); cursor: pointer; text-align: left; }
.history-select span { width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 600; }
.history-select small { color: var(--muted); font-size: 10px; }
.history-action { width: 44px; height: 44px; flex-shrink: 0; border: 0; border-radius: 5px; background: none; color: var(--muted); cursor: pointer; }
.history-action.danger:hover { color: #a23b32; }
.rename-form { display: flex; flex-wrap: wrap; gap: 5px; padding: 7px; }
.rename-form input { width: 100%; box-sizing: border-box; border: 1px solid var(--line); border-radius: 6px; padding: 7px; background: var(--card); color: var(--ink); }
.rename-form button { border: 0; background: none; color: var(--accent); cursor: pointer; font-size: 10.5px; }
.partner-body { flex: 1; min-height: 0; overflow-y: auto; overflow-anchor: none; overscroll-behavior-y: contain; padding: 20px; display: flex; align-items: center; justify-content: center; }
.partner-body:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.partner-body.chatting { display: block; padding: 18px 16px 28px; }
.disabled-note { text-align: center; max-width: 300px; }
.dn-title { font-size: 18px; margin-bottom: 8px; }
.disabled-note p { font-size: var(--partner-body-font-size); line-height: 1.6; color: var(--muted); margin: 0 0 16px; overflow-wrap: anywhere; }
.dn-btn { background: none; border: 1px solid var(--accent); color: var(--accent); border-radius: 8px; padding: 9px 16px; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.messages { display: flex; flex-direction: column; gap: 16px; }
.context-chip { align-self: center; max-width: 100%; padding: 5px 9px; border: 1px solid var(--line); border-radius: 999px; color: var(--muted); font-size: 10.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.message { min-width: 0; max-width: 92%; }
.message.user { align-self: flex-end; background: var(--soft); border-radius: 12px 12px 3px 12px; padding: 10px 12px; }
.message.assistant { align-self: flex-start; }
.message-head { min-height: 19px; margin-bottom: 4px; display: flex; align-items: center; gap: 7px; }
.message-role { color: var(--muted); font-size: 10px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
.copy-response { margin-left: auto; border: 0; padding: 1px 3px; background: none; color: var(--accent); cursor: pointer; font-size: 10px; font-weight: 600; }
.copy-response:disabled { opacity: .45; cursor: default; }
.copy-feedback { font-size: 10px; color: var(--muted); }
.copy-feedback.error, .reference-error { color: #a23b32; }
.reference-error { margin-top: 6px; font-size: 11.5px; }
.message-content { color: var(--ink); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.plain-message { white-space: pre-wrap; }
.assistant-message { min-width: 0; line-height: max(24px, 1.6em); }
.assistant-message :deep(:is(h1, h2, h3, h4, h5, h6)) { line-height: max(24px, 1.2em); }
.assistant-message :deep(:is(.scripture-reference, .citation-status)) {
  position: relative;
  display: inline-block;
  min-width: 24px;
  max-width: 100%;
  pointer-events: none;
}
.assistant-message :deep(:is(.scripture-reference, .citation-status)::before) {
  position: absolute;
  inset: 0;
  content: '';
  pointer-events: auto;
}
.assistant-message :deep(.scripture-reference:focus-visible) { outline: none; }
.assistant-message :deep(.scripture-reference:focus-visible .citation-label) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.stream-cursor { display: inline-block; width: 6px; height: 12px; margin-left: 2px; background: var(--accent); animation: pulse .8s ease-in-out infinite alternate; }
.message-status { display: flex; align-items: center; gap: 8px; margin-top: 6px; color: #a23b32; font-size: 11.5px; }
.message-status button { border: 1px solid currentColor; border-radius: 6px; padding: 3px 7px; background: none; color: inherit; cursor: pointer; }
.chat-error { color: #a23b32; font-size: 12px; }
.composer { flex-shrink: 0; border-top: 1px solid var(--line); padding: 14px 20px; display: flex; align-items: center; gap: 10px; }
.composer input { flex: 1; min-width: 0; background: var(--paper); border: 1px solid var(--line); border-radius: 9px; padding: 11px 13px; font-size: 13px; color: var(--ink); outline: none; }
.send { width: 44px; height: 44px; flex-shrink: 0; border-radius: 9px; background: var(--accent); color: var(--on-accent); border: none; font-size: 16px; cursor: pointer; }
.send.cancel { font-size: 11px; }
.send:disabled, .composer input:disabled { opacity: .5; cursor: not-allowed; }
@keyframes pulse { to { opacity: .35; } }
.stream-status { margin-left: 4px; color: var(--muted); font-size: 12px; font-style: italic; }
@media (max-width: 768px) {
  .partner { width: 100%; flex: 1; }
  .assistant-message :deep(:is(.scripture-reference, .citation-status)) {
    min-width: 44px;
    padding-block: var(--citation-top, 0px) var(--citation-bottom, 0px);
    margin-block: calc(-1 * var(--citation-top, 0px)) calc(-1 * var(--citation-bottom, 0px));
  }
  .availability { display: none; }
  .history-wrap { position: static; }
  .history-menu { right: 14px; top: calc(100% - 4px); width: min(340px, calc(100vw - 28px)); }
  .composer { padding: 12px 14px; }
  .composer input { font-size: 16px; }
}
@media (max-width: 768px) and (max-height: 430px) {
  .partner-topbar:has(.history-menu) {
    height: auto;
    display: grid;
    grid-template-columns: 8px auto 1fr auto 44px;
    padding-block: 7px;
  }
  .history-wrap:has(.history-menu) { display: contents; }
  .history-menu {
    position: static;
    grid-area: 2 / 1 / 3 / -1;
    justify-self: end;
    width: min(310px, 100%);
    box-sizing: border-box;
    max-height: 34dvh;
  }
  .partner-body { align-items: safe center; }
}
@media (max-width: 360px) {
  .message.assistant { max-width: calc(100% + 16px); margin-inline: -8px; }
}
</style>
