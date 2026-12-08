// @vitest-environment happy-dom
// Keyboard activation, dynamic focus containment, and error recovery supplement
// the static accessibility checks with runtime assertions.
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick, ref } from 'vue'
import userEvent from '@testing-library/user-event'
import ModalDialog from './ModalDialog.vue'

const mounted: ReturnType<typeof mount>[] = []
afterEach(() => {
  mounted.forEach((wrapper) => wrapper.unmount())
  mounted.length = 0
  document.body.innerHTML = ''
})

describe('foreground modal ownership', () => {
  function stack() {
    const host = mount(defineComponent({
      components: { ModalDialog },
      setup: () => ({ lower: ref(false), upper: ref(false) }),
      template: `<button id="opener" @click="lower = true">Open</button>
        <ModalDialog v-if="lower" labelledby="lower-title" @close="lower = false">
          <h2 id="lower-title">Lower</h2><button id="open-upper" @click="upper = true">Open another</button><button id="lower-last">Lower last</button>
        </ModalDialog>
        <ModalDialog v-if="upper" labelledby="upper-title" @close="upper = false">
          <h2 id="upper-title">Upper</h2><button id="upper-first">Upper first</button><button id="upper-last">Upper last</button>
        </ModalDialog>`
    }), { attachTo: document.body })
    mounted.push(host)
    return { host, user: userEvent.setup(), opener: host.get('#opener').element as HTMLButtonElement }
  }
  it('traps focus and Escape only in the foreground, then restores the lower dialog and original background', async () => {
    const { host, user, opener } = stack()
    await user.click(opener)
    const openUpper = document.getElementById('open-upper') as HTMLButtonElement
    await user.click(openUpper)
    const lower = document.querySelector('[aria-labelledby="lower-title"]')!
    const upper = document.querySelector('[aria-labelledby="upper-title"]')!
    expect(lower.getAttribute('inert')).toBe('')
    expect(lower.getAttribute('aria-hidden')).toBe('true')
    expect(upper.hasAttribute('inert')).toBe(false)
    expect(upper.getAttribute('aria-modal')).toBe('true')
    expect(lower.getAttribute('aria-modal')).toBe('false')
    lower.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(host.vm.lower).toBe(true)
    expect(document.activeElement?.id).toBe('upper-first')
    await user.keyboard('{Shift>}{Tab}{/Shift}')
    expect(document.activeElement?.id).toBe('upper-last')
    await user.keyboard('{Tab}')
    expect(document.activeElement?.id).toBe('upper-first')
    await user.keyboard('{Escape}')
    await nextTick()
    expect(host.vm.upper).toBe(false)
    expect(host.vm.lower).toBe(true)
    expect(lower.hasAttribute('inert')).toBe(false)
    expect(lower.getAttribute('aria-modal')).toBe('true')
    expect(lower.hasAttribute('aria-hidden')).toBe(false)
    expect(document.activeElement).toBe(openUpper)
    expect(opener.parentElement?.hasAttribute('inert')).toBe(true)
    await user.keyboard('{Escape}')
    await nextTick()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
    expect(opener.parentElement?.hasAttribute('inert')).toBe(false)
    expect(opener.parentElement?.hasAttribute('aria-hidden')).toBe(false)
    expect(document.activeElement).toBe(opener)
  })

  it('keeps foreground ownership when the lower dialog unmounts first and restores saved attributes after final close', async () => {
    const background = document.createElement('div')
    background.setAttribute('inert', 'inert')
    background.setAttribute('aria-hidden', 'false')
    document.body.append(background)
    const { host, user, opener } = stack()
    await user.click(opener)
    await user.click(document.getElementById('open-upper')!)
    host.vm.lower = false
    await nextTick()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(opener.parentElement?.hasAttribute('inert')).toBe(true)
    expect(document.activeElement?.id).toBe('upper-first')
    await user.keyboard('{Tab}')
    expect(document.activeElement?.id).toBe('upper-last')
    await user.keyboard('{Escape}')
    await nextTick()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
    expect(opener.parentElement?.hasAttribute('inert')).toBe(false)
    expect(opener.parentElement?.hasAttribute('aria-hidden')).toBe(false)
    expect(background.getAttribute('inert')).toBe('inert')
    expect(background.getAttribute('aria-hidden')).toBe('false')
    expect(document.activeElement).toBe(opener)
  })
  it('restores a visible focus target if opened with no focused invoker', async () => {
    const { host, user, opener } = stack()
    expect(document.activeElement).toBe(document.body)
    host.vm.upper = true
    await nextTick()
    expect(document.activeElement?.id).toBe('upper-first')
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(opener)
  })

})
