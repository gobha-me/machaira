// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { api, type ChatMessage } from '../services/api'
import { useAiProvider } from '../stores/aiProvider'
import { useChatConversations } from '../stores/chatConversations'
import { useReader } from '../stores/reader'
import { useSettings } from '../stores/settings'
import StudyPartner from './StudyPartner.vue'

let pinia: ReturnType<typeof createPinia>

function message(
  id: string,
  role: ChatMessage['role'],
  content: string,
  passage: ChatMessage['passage'],
  status: ChatMessage['status'] = 'completed',
  replyToMessageId: string | null = null
): ChatMessage {
  return {
    id, role, content, passage, status, replyToMessageId,
    error: status === 'interrupted' ? 'Response interrupted' : null,
    createdAt: 100,
    updatedAt: 100
  }
}

function chapter(book: string, chapter: number, n: number) {
  return {
    module: 'WEB', book, bookName: book, chapter,
    verses: [{ n, text: 'Verse', notes: [], segments: [], crossReferences: [] }]
  }
}

function loadPassage(book: string, number: number, verse: number) {
  const reader = useReader()
  reader.moduleName = 'WEB'
  reader.books = [{ code: book, name: book, section: 'nt', chapters: number }]
  reader.book = book
  reader.chapter = number
  reader.data = chapter(book, number, verse)
}

describe('StudyPartner', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    vi.restoreAllMocks()
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) }
    })
  })

  it('announces streaming with a static status when motion is reduced', async () => {
    useAiProvider().available = true
    useAiProvider().provider = { kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'test', hasApiKey: false }
    const chats = useChatConversations()
    chats.activeId = 'first'
    chats.current = {
      id: 'first', title: 'Saved', createdAt: 100, updatedAt: 100,
      messages: [message('answer', 'assistant', 'Partial response', null, 'streaming')]
    }
    const settings = useSettings()
    settings.setReduceMotion('on')
    const wrapper = mount(StudyPartner, {
      props: { passage: { reference: 'John 1:1', module: 'WEB', content: 'The Word' } },
      global: { plugins: [pinia], stubs: { VoiceInputButton: true } }
    })
    try {
      expect(wrapper.get('.stream-status[role="status"]').text()).toBe('Writing…')
      expect(wrapper.find('.stream-cursor').exists()).toBe(false)

      settings.setReduceMotion('off')
      await flushPromises()
      expect(wrapper.find('.stream-status').exists()).toBe(false)
      expect(wrapper.find('.stream-cursor').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  describe('scroll pinning', () => {
    let resized: () => void
    const disconnect = vi.fn()
    let wrapper: ReturnType<typeof mount>
    let height: number
    let viewport: number
    let top: number

    beforeEach(() => {
      vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { resized = callback }
        observe = vi.fn()
        disconnect = disconnect
      })
      const chats = useChatConversations()
      chats.activeId = 'first'
      chats.current = {
        id: 'first', title: 'Saved', createdAt: 100, updatedAt: 100,
        messages: [message('answer', 'assistant', 'Partial response', null, 'streaming')]
      }
      wrapper = mount(StudyPartner, {
        props: { passage: { reference: 'John 1:1', module: 'WEB', content: 'The Word' } },
        global: { plugins: [pinia], stubs: { VoiceInputButton: true } }
      })
      height = 1000
      viewport = 400
      top = 0
      Object.defineProperties(wrapper.get('.partner-body').element, {
        scrollHeight: { get: () => height },
        clientHeight: { get: () => viewport },
        scrollTop: {
          get: () => top,
          set: (value: number) => { top = Math.max(0, Math.min(value, height - viewport)) }
        }
      })
      resized()
    })

    afterEach(() => {
      wrapper.unmount()
      vi.unstubAllGlobals()
    })

    async function stream(status: ChatMessage['status'] = 'streaming'): Promise<void> {
      height += 200
      const answer = useChatConversations().current!.messages[0]
      answer.content += ' More response text.'
      answer.status = status
      await flushPromises()
    }

    it.each([
      { distance: 0, follows: true },
      { distance: 24, follows: true },
      { distance: 24.5, follows: false },
      { distance: 400, follows: false },
      // Safari can report overscroll beyond the bottom.
      { distance: -10, follows: true }
    ])('handles a bottom distance of $distance without stealing the reading position', async ({ distance, follows }) => {
      top = height - viewport - distance
      const readingPosition = top
      await wrapper.get('.partner-body').trigger('scroll')
      await stream()
      expect(top).toBe(follows ? height - viewport : readingPosition)
    })

    it('keeps a scroll-up through streaming failure and resize, then resumes at the bottom', async () => {
      top = 120
      await wrapper.get('.partner-body').trigger('scroll')
      await stream('failed')
      viewport = 300
      resized()
      expect(top).toBe(120)

      top = height - viewport
      await wrapper.get('.partner-body').trigger('scroll')
      await stream('completed')
      expect(top).toBe(height - viewport)
    })

    it('honors a user scroll-up between a message mutation and the queued DOM update', async () => {
      const pendingStream = stream()
      top = 100
      await wrapper.get('.partner-body').trigger('scroll')
      await pendingStream
      expect(top).toBe(100)
    })

    it.each([true, false])('preserves pinning (%s) while hidden and streaming', async (pinned) => {
      if (!pinned) {
        top = 100
        await wrapper.get('.partner-body').trigger('scroll')
      }
      viewport = 0
      await wrapper.get('.partner-body').trigger('scroll')
      await stream()
      const hiddenPosition = top
      resized()
      expect(top).toBe(hiddenPosition)
      viewport = 400
      resized()
      expect(top).toBe(pinned ? height - viewport : 100)
    })

    it('pins a newly selected conversation even after scrolling up in the previous one', async () => {
      top = 100
      await wrapper.get('.partner-body').trigger('scroll')
      useChatConversations().activeId = 'second'
      useChatConversations().current = {
        id: 'second', title: 'Another chat', createdAt: 100, updatedAt: 100,
        messages: [message('other-answer', 'assistant', 'Saved response', null)]
      }
      await flushPromises()
      expect(top).toBe(height - viewport)
    })

    it('handles a transcript shorter than the viewport and disconnects on unmount', async () => {
      height = 100
      top = 0
      await wrapper.get('.partner-body').trigger('scroll')
      await stream()
      expect(top).toBe(0)
      height = 1000
      resized()
      expect(top).toBe(600)
      wrapper.unmount()
      expect(disconnect).toHaveBeenCalled()
    })
  })

  it('renders saved passage changes and retryable interrupted attempts', async () => {
    const chats = useChatConversations()
    const ai = useAiProvider()
    const settings = useSettings()
    settings.drawApocrypha = false
    ai.available = true
    ai.provider = {
      kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'llama', hasApiKey: false
    }
    ai.ready = true
    chats.activeId = 'conversation-1'
    chats.list = [{ id: 'conversation-1', title: 'Grace', createdAt: 100, updatedAt: 100 }]
    chats.current = {
      ...chats.list[0],
      messages: [
        message('user-1', 'user', 'First question', { reference: 'John 1:1', module: 'WEB' }),
        message('assistant-1', 'assistant', '**First answer**', null, 'completed', 'user-1'),
        message('user-2', 'user', 'Second question', { reference: 'Romans 8:1', module: 'WEB' }),
        message('assistant-2', 'assistant', 'Partial answer', null, 'interrupted', 'user-2')
      ]
    }
    vi.spyOn(chats, 'retry').mockResolvedValue()
    const wrapper = mount(StudyPartner, {
      props: { passage: { reference: 'Romans 8:1', module: 'WEB', content: 'No condemnation' } },
      global: { plugins: [pinia] }
    })

    expect(wrapper.findAll('.context-chip').map((item) => item.text())).toEqual([
      'Context · John 1:1 · WEB',
      'Context · Romans 8:1 · WEB'
    ])
    expect(wrapper.get('strong').text()).toBe('First answer')
    expect(wrapper.get('.message-status').text()).toContain('Response interrupted')
    await wrapper.get('.message-status button').trigger('click')
    expect(chats.retry).toHaveBeenCalledWith('assistant-2', {
      alwaysCite: true,
      drawApocrypha: false
    })
  })

  it('exposes history and starts a clean unsaved chat', async () => {
    const chats = useChatConversations()
    const ai = useAiProvider()
    ai.available = true
    ai.provider = {
      kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'llama', hasApiKey: false
    }
    ai.ready = true
    chats.activeId = 'conversation-1'
    chats.list = [{ id: 'conversation-1', title: 'Saved chat', createdAt: 100, updatedAt: 100 }]
    chats.current = { ...chats.list[0], messages: [] }
    const wrapper = mount(StudyPartner, {
      props: { passage: { reference: 'John 1:1', module: 'WEB', content: 'The Word' } },
      global: { plugins: [pinia] }
    })

    await wrapper.get('.history-toggle').trigger('click')
    expect(wrapper.get('.history-menu').text()).toContain('Saved chat')
    await wrapper.get('.new-chat').trigger('click')
    expect(chats.activeId).toBeNull()
    expect(chats.current).toBeNull()
  })

  it('keeps streaming and failed lookups plain and retries once per chapter on the next reply', async () => {
    useAiProvider().available = true
    useAiProvider().provider = { kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'test', hasApiKey: false }
    useAiProvider().ready = true
    loadPassage('John', 1, 1)
    useReader().books.push({ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 })
    let resolveRetry!: (value: ReturnType<typeof chapter>) => void
    const retry = new Promise<ReturnType<typeof chapter>>(resolve => { resolveRetry = resolve })
    const fetchChapter = vi.spyOn(api, 'chapter')
      .mockRejectedValueOnce(new Error('Offline'))
      .mockReturnValueOnce(retry)
    const chats = useChatConversations()
    chats.activeId = 'first'
    chats.current = {
      id: 'first', title: 'Saved', createdAt: 100, updatedAt: 100,
      messages: [message('answer', 'assistant', 'Genesis 1:1 and Genesis 1:2.', null, 'streaming')]
    }
    const wrapper = mount(StudyPartner, {
      props: { passage: { reference: 'John 1:1', module: 'WEB', content: 'The Word' } },
      global: { plugins: [pinia] }
    })
    await flushPromises()
    expect(fetchChapter).not.toHaveBeenCalled()
    expect(wrapper.findAll('[aria-label$="pending verification"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('Genesis 1:1 and Genesis 1:2.')
    expect(wrapper.find('a.scripture-reference').exists()).toBe(false)

    chats.current.messages[0].status = 'completed'
    await flushPromises()
    expect(fetchChapter).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('[aria-label$="unverified reference"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('Genesis 1:1 and Genesis 1:2.')
    expect(wrapper.find('a.scripture-reference').exists()).toBe(false)

    chats.current.messages.push(message('other', 'assistant', 'See John 1:1.', null, 'streaming'))
    await flushPromises()
    chats.current.messages[1].content = 'No other references.'
    chats.current.messages[1].status = 'completed'
    await flushPromises()
    useReader().data = chapter('John', 1, 1)
    await flushPromises()
    expect(fetchChapter).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('[aria-label$="unverified reference"]')).toHaveLength(2)

    chats.current.messages.push(message('next', 'assistant', 'See Genesis 1:1.', null))
    await flushPromises()
    expect(fetchChapter).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('[data-status=" (unverified)"]')).toHaveLength(3)
    useReader().data = chapter('John', 1, 1)
    await flushPromises()
    expect(fetchChapter).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('[data-status=" (unverified)"]')).toHaveLength(3)
    resolveRetry(chapter('Gen', 1, 1))
    await flushPromises()
    expect(fetchChapter).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('a.scripture-reference').map(a => a.text())).toEqual(['Genesis 1:1', 'Genesis 1:1'])
    expect(wrapper.text()).toContain('Genesis 1:2 (unverified)')
    wrapper.unmount()
  })

  it.each([
    { screen: 'settings', closable: true, destination: 'read' },
    { screen: 'settings', closable: false, destination: 'read' },
    { screen: 'study', closable: true, destination: 'study' },
    { screen: 'study', closable: false, destination: 'study' }
  ])('flags invalid replies, logs outside citations and opens references from $screen (closable=$closable)', async ({ screen, closable, destination }) => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: ['settings', 'read', 'study'].map(name => ({ name, path: '/' + name, component: StudyPartner }))
    })
    await router.push('/' + screen)
    loadPassage('John', 3, 16)
    useAiProvider().available = true
    useAiProvider().provider = { kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'test', hasApiKey: false }
    useAiProvider().ready = true
    vi.spyOn(api, 'chapter').mockResolvedValue(chapter('John', 3, 16))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const chats = useChatConversations()
    chats.activeId = 'first'
    const invalid = ['John 3:99', 'Hezekiah 1:1', 'Gideon 1:1', 'Barnabas 2:3']
    const answer = message('answer', 'assistant', `${invalid.join(', ')} and John 3:16.`, null)
    chats.current = {
      id: 'first', title: 'Saved', createdAt: 100, updatedAt: 100,
      messages: [{ ...answer, citations: [...invalid, 'John 3:16'].map(label => ({ label, sourceId: null })) }]
    }
    const openDrawer = () => mount(StudyPartner, {
      props: { passage: { reference: 'John 3:16', module: 'WEB', content: 'Verse' }, closable },
      global: { plugins: [pinia, router] }
    })
    const wrapper = openDrawer()
    await flushPromises()
    for (const label of invalid) {
      expect(wrapper.get(`[aria-label="${label}, unverified reference"]`).text()).toBe(label + ' (unverified)')
    }
    expect(wrapper.text()).toContain('John 3:16 (not from sources)')
    expect(warn).toHaveBeenCalledWith('Study partner citation not from sources', 'John 3:16')
    expect(warn).toHaveBeenCalledTimes(1)
    await wrapper.get('a.scripture-reference [aria-hidden="true"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe(destination)
    expect(useReader().selectedVerse).toBe(16)
    expect(wrapper.emitted('reference-opened')).toHaveLength(1)
    expect(wrapper.emitted('close')).toBeUndefined()
    wrapper.unmount()

    const reopened = openDrawer()
    await flushPromises()
    expect(reopened.text()).toContain('John 3:16 (not from sources)')
    expect(warn).toHaveBeenCalledTimes(1)
    chats.current.messages.push({ ...chats.current.messages[0], id: 'another-answer' })
    await flushPromises()
    expect(warn).toHaveBeenCalledTimes(2)
    reopened.unmount()
  })

  it('verifies context and retrieved verses in the active translation before linking', async () => {
    loadPassage('John', 1, 1)
    useAiProvider().available = true
    useAiProvider().provider = { kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'test', hasApiKey: false }
    useAiProvider().ready = true
    const reader = useReader()
    reader.books.push({ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 })
    const fetchChapter = vi.spyOn(api, 'chapter').mockResolvedValue(chapter('Gen', 1, 1))
    const chats = useChatConversations()
    chats.activeId = 'first'
    chats.current = {
      id: 'first', title: 'Saved', createdAt: 100, updatedAt: 100,
      messages: [message('answer', 'assistant',
        'John 1:1 and [Genesis 1:1](https://example.org). [John 1:99](https://example.org), John 1:1-2, Genesis 51:1, John 0:1, John 1:0, [Book of Imaginary 1:2](https://example.org).', null)]
    }
    const wrapper = mount(StudyPartner, {
      attachTo: document.body,
      props: { passage: { reference: 'John 1:1', module: 'WEB', content: 'The Word' } },
      global: { plugins: [pinia] }
    })
    expect(wrapper.findAll('a').map(a => a.text())).toEqual(['John 1:1'])
    expect(wrapper.text()).toContain('John 1:1 and Genesis 1:1.')
    expect(wrapper.text()).toContain('Book of Imaginary 1:2 (unverified)')
    await flushPromises()
    const links = wrapper.findAll('a.scripture-reference')
    expect(links.map(a => a.text())).toEqual(['John 1:1', 'Genesis 1:1'])
    expect(wrapper.text().match(/unverified/gi)).toHaveLength(6)
    expect(fetchChapter).toHaveBeenCalledWith('WEB', 'Gen', 1)
    const user = userEvent.setup()
    const link = links[1].element as HTMLElement
    link.focus()
    await user.keyboard('{Enter}')
    await flushPromises()
    expect([reader.book, reader.chapter, reader.selectedVerse]).toEqual(['Gen', 1, 1])
    expect(chats.activeId).toBe('first')
    expect(document.activeElement).toBe(links[1].element)
    reader.moduleName = 'KJV'
    await flushPromises()
    expect(wrapper.find('a.scripture-reference').exists()).toBe(false)
    wrapper.unmount()
  })

  it('waits for new books and ignores an old chapter response after switching translations', async () => {
    useAiProvider().available = true
    useAiProvider().provider = { kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'test', hasApiKey: false }
    useAiProvider().ready = true
    loadPassage('John', 1, 1)
    const reader = useReader()
    reader.books.push({ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 })
    let resolveWeb!: (value: ReturnType<typeof chapter>) => void
    const pending = new Promise<ReturnType<typeof chapter>>(resolve => { resolveWeb = resolve })
    const fetchChapter = vi.spyOn(api, 'chapter')
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ ...chapter('Gen', 1, 2), module: 'KJV' })
      .mockResolvedValueOnce({ ...chapter('Rom', 8, 1), module: 'KJV' })
    const chats = useChatConversations()
    chats.activeId = 'first'
    chats.current = {
      id: 'first', title: 'Saved', createdAt: 100, updatedAt: 100,
      messages: [message('answer', 'assistant', 'Genesis 1:1 and Romans 8:1.', null)]
    }
    const wrapper = mount(StudyPartner, {
      props: { passage: { reference: 'John 1:1', module: 'WEB', content: 'The Word' } },
      global: { plugins: [pinia] }
    })
    expect(fetchChapter).toHaveBeenCalledWith('WEB', 'Gen', 1)
    expect(wrapper.text()).toContain('Romans 8:1 (unverified)')
    reader.moduleName = 'KJV'
    await flushPromises()
    expect(fetchChapter).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('[aria-label$="pending verification"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('Genesis 1:1 and Romans 8:1.')
    expect(wrapper.find('a.scripture-reference').exists()).toBe(false)

    reader.books = [...reader.books, { code: 'Rom', name: 'Romans', section: 'nt', chapters: 16 }]
    await flushPromises()
    expect(fetchChapter.mock.calls).toEqual([['WEB', 'Gen', 1], ['KJV', 'Gen', 1], ['KJV', 'Rom', 8]])
    expect(wrapper.text()).toContain('Genesis 1:1 (unverified) and Romans 8:1.')
    resolveWeb(chapter('Gen', 1, 1))
    await flushPromises()
    expect(wrapper.text()).toContain('Genesis 1:1 (unverified) and Romans 8:1.')
    expect(wrapper.findAll('a.scripture-reference').map(a => a.text())).toEqual(['Romans 8:1'])
    wrapper.unmount()
  })

  it('copies original Markdown and opens a canonical reference without switching chat', async () => {
    const chats = useChatConversations()
    const ai = useAiProvider()
    const reader = useReader()
    ai.available = true
    ai.provider = {
      kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'llama', hasApiKey: false
    }
    ai.ready = true
    chats.activeId = 'conversation-1'
    chats.list = [{ id: 'conversation-1', title: 'Saved chat', createdAt: 100, updatedAt: 100 }]
    chats.current = {
      ...chats.list[0],
      messages: [
        message('user-1', 'user', 'What does this mean?', { reference: 'John 3:16', module: 'WEB' }),
        message('assistant-1', 'assistant', '**Read John 3:16.**', null, 'completed', 'user-1')
      ]
    }
    loadPassage('John', 3, 16)
    const open = vi.spyOn(reader, 'openAvailableRef').mockResolvedValue({ ok: true })
    const wrapper = mount(StudyPartner, {
      props: { passage: { reference: 'John 3:16', module: 'WEB', content: 'For God so loved' } },
      global: { plugins: [pinia] }
    })

    await wrapper.get('.copy-response').trigger('click')
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('**Read John 3:16.**')
    expect(wrapper.get('.copy-feedback').text()).toBe('Copied')

    await wrapper.get('a.scripture-reference').trigger('click')
    expect(open).toHaveBeenCalledWith(
      { book: 'John', chapter: 3, verseStart: 16, verseEnd: 16 }, 'reference', expect.any(Function)
    )
    expect(chats.activeId).toBe('conversation-1')
    expect(chats.current?.id).toBe('conversation-1')
  })

  it('keeps the passage and chat when copying fails and a verified reference fails to reload', async () => {
    const chats = useChatConversations()
    const ai = useAiProvider()
    const reader = useReader()
    ai.available = true
    ai.provider = {
      kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'llama', hasApiKey: false
    }
    ai.ready = true
    chats.activeId = 'conversation-1'
    chats.list = [{ id: 'conversation-1', title: 'Saved chat', createdAt: 100, updatedAt: 100 }]
    chats.current = {
      ...chats.list[0],
      messages: [message('assistant-1', 'assistant', 'See Genesis 1:1.', null)]
    }
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'))
    loadPassage('John', 3, 16)
    reader.books.push({ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 })
    const fetchChapter = vi.spyOn(api, 'chapter')
      .mockResolvedValueOnce(chapter('Gen', 1, 1))
      .mockRejectedValueOnce(new Error('offline'))
    const wrapper = mount(StudyPartner, {
      props: { passage: { reference: 'John 3:16', module: 'WEB', content: 'For God so loved' } },
      global: { plugins: [pinia] }
    })

    await wrapper.get('.copy-response').trigger('click')
    expect(wrapper.get('.copy-feedback.error').text()).toBe('Copy failed')
    await wrapper.get('a.scripture-reference').trigger('click')
    await flushPromises()
    expect(fetchChapter.mock.calls).toEqual([['WEB', 'Gen', 1], ['WEB', 'Gen', 1]])
    expect([reader.book, reader.chapter]).toEqual(['John', 3])
    expect(wrapper.get('.reference-error').text()).toBe('This reference is not available in WEB.')
    expect(chats.activeId).toBe('conversation-1')
  })

  it('names send/stop controls, rejects blank questions, and announces a send failure', async () => {
    const user = userEvent.setup()
    const chats = useChatConversations()
    const ai = useAiProvider()
    ai.ready = true
    const send = vi.spyOn(chats, 'send').mockImplementation(async () => {
      chats.error = 'Provider offline'
    })
    const wrapper = mount(StudyPartner, {
      attachTo: document.body,
      props: { passage: { reference: 'John 1:1', module: 'WEB', content: 'In the beginning' } },
      global: { plugins: [pinia], stubs: { VoiceInputButton: true } }
    })
    try {
      expect(wrapper.get('button.send').attributes('aria-label')).toBe('Send question')
      expect(wrapper.get('button.send').attributes('disabled')).toBeDefined()
      ai.available = true
      ai.provider = { kind: 'local', baseUrl: 'http://localhost:11434/v1', model: 'llama', hasApiKey: false }
      chats.draft = '   '
      await flushPromises()
      await user.click(wrapper.get('button.send').element)
      expect(send).not.toHaveBeenCalled()
      chats.draft = 'What does this mean?'
      await flushPromises()
      ;(wrapper.get('button.send').element as HTMLElement).focus()
      await user.keyboard('{Enter}')
      expect(send).toHaveBeenCalledOnce()
      expect(wrapper.get('[role="alert"]').text()).toBe('Provider offline')
      chats.sending = true
      await flushPromises()
      expect(wrapper.get('button.send').attributes('aria-label')).toBe('Stop response')
      expect(wrapper.get('button.send').attributes('type')).toBe('button')
    } finally {
      wrapper.unmount()
      document.body.innerHTML = ''
    }
  })

})
