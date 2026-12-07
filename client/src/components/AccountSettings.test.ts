// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type ManagedUser } from '../services/api'
import { useAuth } from '../stores/auth'
import AccountSettings from './AccountSettings.vue'

const member: ManagedUser = { id: 'member', username: 'Reader', role: 'member', disabled: false, createdAt: 1 }

function mountSettings() {
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuth().user = { id: 'owner', username: 'Owner', role: 'admin', mustChangePassword: false, setupCompleted: true }
  return mount(AccountSettings, { global: { plugins: [pinia] } })
}

describe('Account provisioning', () => {
  beforeEach(() => {
    vi.spyOn(api, 'users').mockResolvedValue([])
    vi.spyOn(api, 'createUser').mockResolvedValue(member)
  })
  afterEach(() => vi.restoreAllMocks())

  it('disables Create until the fields are valid and explains the password requirements', async () => {
    const wrapper = mountSettings()
    try {
      const form = wrapper.get('.create-form')
      const username = form.get<HTMLInputElement>('input[aria-label="Username"]')
      const password = form.get<HTMLInputElement>('input[aria-label="Temporary password"]')
      const create = form.get('button')
      expect(create.attributes('disabled')).toBeDefined()
      expect(form.get('#temporary-password-help').text()).toContain('12–256 characters')
      await username.setValue('Reader')
      await password.setValue('too short')
      expect(create.attributes('disabled')).toBeDefined()
      await password.setValue('a valid password')
      expect(create.attributes('disabled')).toBeUndefined()
      await username.setValue('  ')
      expect(create.attributes('disabled')).toBeDefined()
      await form.trigger('submit')
      expect(api.createUser).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it('reports successful provisioning and refreshes the list', async () => {
    vi.mocked(api.users).mockRejectedValueOnce(new ApiError(503, { message: 'User list unavailable' })).mockResolvedValueOnce([member])
    const wrapper = mountSettings()
    try {
      await flushPromises()
      expect(wrapper.get('.users-error').text()).toContain('User list unavailable')
      const form = wrapper.get('.create-form')
      await form.get<HTMLInputElement>('input[aria-label="Username"]').setValue('Reader')
      await form.get<HTMLInputElement>('input[aria-label="Temporary password"]').setValue('a valid password')
      await form.trigger('submit')
      await flushPromises()
      expect(api.createUser).toHaveBeenCalledWith('Reader', 'a valid password', 'member')
      expect(form.get('[role="status"]').text()).toContain('Reader')
      expect(form.get('[role="status"]').text()).toContain('created')
      expect(wrapper.get('.user-row').text()).toContain('Reader')
      expect(wrapper.find('.users-error').exists()).toBe(false)
      expect(form.get<HTMLInputElement>('input[aria-label="Username"]').element.value).toBe('')
      expect(form.get<HTMLInputElement>('input[aria-label="Temporary password"]').element.value).toBe('')
    } finally { wrapper.unmount() }
  })

  it('announces a failed provision and preserves the entered fields', async () => {
    vi.mocked(api.users).mockRejectedValueOnce(new ApiError(503, { message: 'User list unavailable' }))
    vi.mocked(api.createUser).mockRejectedValue(new ApiError(409, { message: 'Username already exists' }))
    const wrapper = mountSettings()
    try {
      await flushPromises()
      expect(wrapper.get('.users-error').text()).toContain('User list unavailable')
      const form = wrapper.get('.create-form')
      await form.get<HTMLInputElement>('input[aria-label="Username"]').setValue('Reader')
      await form.get<HTMLInputElement>('input[aria-label="Temporary password"]').setValue('a valid password')
      await form.get('select').setValue('admin')
      await form.trigger('submit')
      await flushPromises()
      expect(form.get('[role="alert"]').text()).toContain('Username already exists')
      expect(wrapper.get('.users-error').text()).toContain('User list unavailable')
      expect(form.get<HTMLInputElement>('input[aria-label="Username"]').element.value).toBe('Reader')
      expect(form.get<HTMLInputElement>('input[aria-label="Temporary password"]').element.value).toBe('a valid password')
      expect(form.get<HTMLSelectElement>('select').element.value).toBe('admin')
    } finally { wrapper.unmount() }
  })
})
