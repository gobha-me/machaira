// @vitest-environment happy-dom
import { createSSRApp, h } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { mount } from '@vue/test-utils'
import { within } from '@testing-library/dom'
import { describe, expect, it } from 'vitest'
import { pathologicalModule } from '../../test/fixtures/moduleInfo'
import SourceRow from './SourceRow.vue'

describe('SourceRow', () => {
  it.each([
    { installed: false, installing: false, progress: 0, action: 'Install' },
    { installed: true, installing: false, progress: 0, action: 'Remove', canRemove: true },
    { installed: false, installing: true, progress: 73, action: 'Installing 73%' }
  ])('keeps complete pathological metadata beside $action state', async (state) => {
    const app = createSSRApp({
      render: () => h(SourceRow, {
        module: { ...pathologicalModule, installed: state.installed },
        installing: state.installing,
        progress: state.progress,
        canRemove: state.canRemove
      })
    })

    const html = await renderToString(app)

    expect(html).toContain(pathologicalModule.name)
    expect(html).toContain(pathologicalModule.description)
    expect(html).toContain(pathologicalModule.distributionLicense)
    expect(html).toContain(state.action)
  })

  it.each([true, false])('keeps Details without Remove permission when installed is %s', (installed) => {
    const wrapper = mount(SourceRow, {
      props: { module: { ...pathologicalModule, installed }, installing: false, progress: 0, canRemove: false }
    })
    try {
      const row = within(wrapper.get('article').element)
      expect(row.getByRole<HTMLButtonElement>('button', { name: 'Details' }).disabled).toBe(false)
      expect(row.queryByRole('button', { name: 'Remove' })).toBeNull()
      if (installed) {
        expect(row.queryByRole('button', { name: 'Install' })).toBeNull()
      } else {
        expect(row.getByRole<HTMLButtonElement>('button', { name: 'Install' }).disabled).toBe(false)
      }
    } finally {
      wrapper.unmount()
    }
  })
})

describe('SourceRow removal pending state', () => {
  it('marks Remove busy and ARIA-disabled, drops clicks while pending, and accepts clicks again when idle', async () => {
    const wrapper = mount(SourceRow, {
      props: {
        module: { ...pathologicalModule, installed: true },
        installing: false, progress: 0, canRemove: true, removing: false
      }
    })
    try {
      const remove = within(wrapper.get('article').element).getByRole<HTMLButtonElement>('button', { name: 'Remove' })
      expect(remove.getAttribute('aria-busy')).not.toBe('true')
      expect(remove.getAttribute('aria-disabled')).not.toBe('true')
      remove.click()
      expect(wrapper.emitted('uninstall')).toEqual([[pathologicalModule.name]])

      await wrapper.setProps({ removing: true })
      expect(remove.getAttribute('aria-busy')).toBe('true')
      expect(remove.getAttribute('aria-disabled')).toBe('true')
      remove.click()
      remove.click()
      expect(wrapper.emitted('uninstall')).toEqual([[pathologicalModule.name]])

      await wrapper.setProps({ removing: false })
      expect(remove.getAttribute('aria-busy')).not.toBe('true')
      expect(remove.getAttribute('aria-disabled')).not.toBe('true')
      remove.click()
      expect(wrapper.emitted('uninstall')).toEqual([[pathologicalModule.name], [pathologicalModule.name]])
    } finally {
      wrapper.unmount()
    }
  })
})
