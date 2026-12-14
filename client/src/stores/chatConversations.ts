import { defineStore } from 'pinia'
import {
  api,
  type ChatConversation,
  type ChatConversationSummary,
  type ChatMessage,
  type ConversationMessageInput,
  type ConversationStreamHandlers
} from '../services/api'

let activeAbort: AbortController | null = null
let generation = 0

function byUpdated(items: ChatConversationSummary[]): ChatConversationSummary[] {
  return [...items].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

export const useChatConversations = defineStore('chatConversations', {
  state: () => ({
    selectionGeneration: 0,
    pendingSelectionId: null as string | null,
    // Successful deletions are final for the active account. Old list/read
    // responses may still be in flight, so remember them until reset.
    deletedIds: new Set<string>(),
    warnedCitations: new Set<string>(),
    list: [] as ChatConversationSummary[],
    current: null as ChatConversation | null,
    activeId: null as string | null,
    draft: '',
    loaded: false,
    loading: false,
    sending: false,
    error: null as string | null
  }),
  actions: {
    // Message IDs survive chapter rechecks, drawer remounts and conversation reloads.
    warnOutsideCitation(messageId: string, index: number, label: string): void {
      const key = messageId + ':' + index
      if (this.warnedCitations.has(key)) return
      this.warnedCitations.add(key)
      console.warn('Study partner citation not from sources', label)
    },
    async load(): Promise<void> {
      if (this.sending) return
      const activeGeneration = generation
      const selectionGeneration = ++this.selectionGeneration
      this.pendingSelectionId = null
      this.loading = true
      this.error = null
      try {
        const conversations = await api.chatConversations()
        if (activeGeneration !== generation || selectionGeneration !== this.selectionGeneration) return
        const sorted = byUpdated(conversations.filter(item => !this.deletedIds.has(item.id)))
        const id = this.activeId && sorted.some((item) => item.id === this.activeId)
          ? this.activeId
          : sorted[0]?.id ?? null
        this.pendingSelectionId = id
        const current = id ? await api.chatConversation(id) : null
        if (activeGeneration !== generation || selectionGeneration !== this.selectionGeneration) return
        this.list = sorted.filter(item => !this.deletedIds.has(item.id))
        this.activeId = id
        this.current = current
        this.loaded = true
      } catch (error) {
        if (activeGeneration !== generation || selectionGeneration !== this.selectionGeneration) return
        this.error = (error as Error).message
        throw error
      } finally {
        if (activeGeneration === generation && selectionGeneration === this.selectionGeneration) {
          this.pendingSelectionId = null
          this.loading = false
        }
      }
    },

    async select(id: string): Promise<void> {
      if (this.sending || this.deletedIds.has(id)) return
      const activeGeneration = generation
      const selectionGeneration = ++this.selectionGeneration
      this.pendingSelectionId = null
      if (id === this.activeId) {
        this.loading = false
        this.error = null
        return
      }
      this.pendingSelectionId = id
      this.loading = true
      this.error = null
      try {
        const current = await api.chatConversation(id)
        if (activeGeneration !== generation || selectionGeneration !== this.selectionGeneration) return
        this.current = current
        this.activeId = id
        this.draft = ''
      } catch (error) {
        if (activeGeneration !== generation || selectionGeneration !== this.selectionGeneration) return
        this.error = (error as Error).message
        throw error
      } finally {
        if (activeGeneration === generation && selectionGeneration === this.selectionGeneration) {
          this.pendingSelectionId = null
          this.loading = false
        }
      }
    },

    newChat(): void {
      if (this.sending) return
      this.selectionGeneration += 1
      this.pendingSelectionId = null
      this.loading = false
      this.activeId = null
      this.current = null
      this.draft = ''
      this.error = null
    },

    async rename(id: string, title: string): Promise<void> {
      const activeGeneration = generation
      this.error = null
      try {
        const updated = await api.renameChatConversation(id, title)
        if (activeGeneration !== generation) return
        this.upsertSummary(updated)
        if (this.current?.id === id) Object.assign(this.current, updated)
      } catch (error) {
        if (activeGeneration === generation) this.error = (error as Error).message
      }
    },

    async remove(id: string): Promise<void> {
      if (this.sending) return
      const activeGeneration = generation
      this.error = null
      try {
        await api.deleteChatConversation(id)
        if (activeGeneration !== generation) return
        this.deletedIds.add(id)
        this.list = this.list.filter((item) => item.id !== id)
        if (this.pendingSelectionId === id) {
          // Invalidate only the deleted transcript read. A different pending
          // choice or a newly entered draft belongs to the reader, not this delete.
          this.selectionGeneration += 1
          this.pendingSelectionId = null
          this.loading = false
        }
        if (this.activeId === id) {
          const next = this.list[0]?.id
          this.activeId = null
          this.current = null
          if (next && !this.loading) await this.select(next)
        }
      } catch (error) {
        if (activeGeneration === generation) this.error = (error as Error).message
      }
    },

    async send(
      passage: ConversationMessageInput['passage'],
      preferences: ConversationMessageInput['preferences']
    ): Promise<void> {
      const draft = this.draft
      const content = draft.trim()
      if (!content || this.sending || this.loading || !passage.content) return
      const activeGeneration = generation
      const controller = new AbortController()
      activeAbort = controller
      this.sending = true
      this.error = null
      try {
        const conversation = await this.ensureConversation(controller.signal)
        if (activeGeneration !== generation) return
        controller.signal.throwIfAborted()
        if (this.draft === draft) this.draft = ''
        await this.runStream(
          (handlers, signal) => api.streamConversationMessage(
            conversation.id,
            { content, passage, preferences },
            handlers,
            signal
          ),
          { draft, passage }
        )
      } catch (error) {
        if (activeGeneration !== generation) return
        if ((error as Error).name !== 'AbortError') this.error = (error as Error).message
      } finally {
        if (activeGeneration === generation) this.sending = false
        if (activeAbort === controller) activeAbort = null
      }
    },

    async retry(
      assistantMessageId: string,
      preferences: ConversationMessageInput['preferences']
    ): Promise<void> {
      if (!this.current || this.sending || this.loading) return
      const conversationId = this.current.id
      await this.runStream(
        (handlers, signal) => api.retryConversationMessage(
          conversationId,
          assistantMessageId,
          preferences,
          handlers,
          signal
        )
      )
    },

    stop(): void {
      activeAbort?.abort()
      const streaming = [...(this.current?.messages ?? [])].reverse()
        .find((item) => item.status === 'streaming')
      if (streaming) {
        streaming.status = 'interrupted'
        streaming.error = 'Response interrupted'
        streaming.updatedAt = Date.now()
      }
    },

    reset(): void {
      generation += 1
      this.selectionGeneration += 1
      this.pendingSelectionId = null
      this.deletedIds.clear()
      this.warnedCitations.clear()
      activeAbort?.abort()
      activeAbort = null
      this.list = []
      this.current = null
      this.activeId = null
      this.draft = ''
      this.loaded = false
      this.loading = false
      this.sending = false
      this.error = null
    },

    async ensureConversation(signal?: AbortSignal): Promise<ChatConversation> {
      signal?.throwIfAborted()
      if (this.current) return this.current
      const activeGeneration = generation
      const conversation = await api.createChatConversation(signal)
      signal?.throwIfAborted()
      if (activeGeneration !== generation) {
        const error = new Error('Conversation request was cancelled')
        error.name = 'AbortError'
        throw error
      }
      this.current = conversation
      this.activeId = conversation.id
      this.upsertSummary(conversation)
      return conversation
    },

    async runStream(
      request: (handlers: ConversationStreamHandlers, signal: AbortSignal) => Promise<void>,
      submission?: { draft: string; passage: ConversationMessageInput['passage'] }
    ): Promise<void> {
      const activeGeneration = generation
      this.sending = true
      this.error = null
      const controller = new AbortController()
      activeAbort = controller
      const conversationId = this.current?.id
      const previousMessages = new Set(this.current?.messages.map(message => message.id) ?? [])
      const ownsConversation = () => activeGeneration === generation && !!conversationId && this.current?.id === conversationId
      let accepted = false
      let terminalFailure = false
      let assistantId: string | null = null
      const handlers: ConversationStreamHandlers = {
        accepted: ({ conversation, userMessage, assistantMessage }) => {
          if (activeGeneration !== generation) return
          accepted = true
          assistantId = assistantMessage.id
          this.upsertSummary(conversation)
          if (!this.current || this.current.id !== conversation.id) return
          Object.assign(this.current, conversation)
          if (userMessage) this.current.messages.push(userMessage)
          this.current.messages.push(assistantMessage)
        },
        delta: (messageId, text) => {
          if (activeGeneration !== generation) return
          const target = this.current?.messages.find((item) => item.id === messageId)
          if (target) target.content += text
        },
        done: (message) => {
          if (activeGeneration !== generation) return
          this.replaceMessage(message)
          this.touchCurrent(message.updatedAt)
        },
        error: (message) => {
          if (activeGeneration !== generation) return
          terminalFailure = true
          this.replaceMessage(message)
          this.touchCurrent(message.updatedAt)
        }
      }
      try {
        await request(handlers, controller.signal)
        controller.signal.throwIfAborted()
      } catch (error) {
        if (activeGeneration !== generation) return
        if (controller.signal.aborted || (error as Error).name === 'AbortError') {
          if (!accepted && submission && conversationId && ownsConversation()) {
            // Stop may race the server's persisted turn and its accepted event.
            // Make the question recoverable immediately, but keep sending locked
            // until the authoritative transcript can distinguish those cases.
            const unverifiable = 'Could not verify whether the question was saved. Check the conversation before sending it again.'
            const restored = !this.draft
            if (restored) this.draft = submission.draft
            try {
              const recovered = await api.chatConversation(conversationId)
              if (!ownsConversation()) return
              if (recovered.id !== conversationId) {
                this.error = unverifiable
                return
              }
              const persisted = recovered.messages.find(message => !previousMessages.has(message.id) &&
                message.role === 'user' && message.content === submission.draft.trim() &&
                message.passage?.reference === submission.passage.reference.trim() && message.passage.module === submission.passage.module.trim())
              if (persisted) {
                for (const message of recovered.messages) {
                  if (message.role === 'assistant' && message.replyToMessageId === persisted.id && message.status === 'streaming') {
                    message.status = 'interrupted'
                    message.error = 'Response interrupted'
                  }
                }
                // The question is already in the transcript. Never automatically
                // resend it or leave a duplicate composer draft behind.
                if (restored && this.draft === submission.draft) this.draft = ''
              }
              this.current = recovered
              this.upsertSummary(recovered)
            } catch {
              if (ownsConversation()) this.error = unverifiable
            }
          } else {
            const streaming = [...(this.current?.messages ?? [])].reverse()
              .find((item) => item.status === 'streaming')
            if (streaming) {
              streaming.status = 'interrupted'
              streaming.error = 'Response interrupted'
            }
          }
        } else if (!accepted) {
          this.error = (error as Error).message
          if (submission && !this.draft) this.draft = submission.draft
        } else if (!terminalFailure && !this.error) {
          this.error = (error as Error).message
          const conversationId = this.current?.id
          const partial = this.current?.messages.find((item) => item.id === assistantId)
          if (partial?.status === 'streaming') {
            partial.status = 'interrupted'
            partial.error = this.error
          }
          if (conversationId) {
            try {
              const recovered = await api.chatConversation(conversationId)
              if (activeGeneration !== generation || this.current?.id !== conversationId) return
              const target = recovered.messages.find((item) => item.id === assistantId)
              if (!target) return
              if (target?.status === 'streaming') {
                target.status = 'interrupted'
                target.error = this.error
                if (partial && partial.content.length > target.content.length) target.content = partial.content
              }
              this.current = recovered
              this.upsertSummary(recovered)
              if (target?.status === 'completed') this.error = null
            } catch {
              // Keep the interrupted partial response and its retry affordance offline.
            }
          }
        }
      } finally {
        if (activeGeneration === generation) this.sending = false
        if (activeAbort === controller) activeAbort = null
      }
    },

    replaceMessage(updated: ChatMessage): void {
      if (!this.current) return
      const index = this.current.messages.findIndex((item) => item.id === updated.id)
      if (index >= 0) this.current.messages[index] = updated
    },

    touchCurrent(updatedAt: number): void {
      if (!this.current) return
      this.current.updatedAt = updatedAt
      this.upsertSummary(this.current)
    },

    upsertSummary(updated: ChatConversationSummary): void {
      this.list = byUpdated([
        { id: updated.id, title: updated.title, createdAt: updated.createdAt, updatedAt: updated.updatedAt },
        ...this.list.filter((item) => item.id !== updated.id)
      ])
    }
  }
})
