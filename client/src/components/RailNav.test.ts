// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { getByRole, getAllByRole, queryByRole, fireEvent } from '@testing-library/dom'
import RailNav from './RailNav.vue'
import { useUi, type ScreenId } from '../stores/ui'
import { useReadingPlan } from '../stores/readingPlan'

const destinations = ['read', 'plan', 'study', 'map', 'search', 'library', 'journal', 'settings'] as const
const phoneLabels = ['Read', 'Study', 'Search', 'Journal', 'More']
const desktopLabels = ['Read', 'Study', 'Map', 'Search', 'Library', 'Journal', 'Settings']
const moreItems = [
  ['Settings', 'settings'], ['Library', 'library'], ['Map', 'map'], ['Plan', 'plan']
] as const

let wrapper: VueWrapper
let router: Router
beforeEach(async () => {
  router = createRouter({
    history: createMemoryHistory(),
    routes: destinations.map(name => ({ path: '/' + name, name, component: { template: '<div />' } }))
  })
  await router.push('/read')
  const pinia = createPinia()
  wrapper = mount(RailNav, { attachTo: document.body, global: { plugins: [pinia, router] } })
})
afterEach(() => {
  wrapper.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

const phone = () => wrapper.get<HTMLElement>('.tab-bar').element
const desktop = () => wrapper.get<HTMLElement>('.rail-items').element
const more = () => getByRole<HTMLButtonElement>(phone(), 'button', { name: 'More' })
const sheet = () => getByRole(document.body, 'dialog', { name: 'More' })
const labels = (group: HTMLElement) => getAllByRole(group, 'button').map(button => button.textContent?.trim())

async function openMore() {
  const button = more()
  fireEvent.click(button)
  await flushPromises()
  return button
}

describe('responsive RailNav', () => {
  it.each(['read', 'study', 'search', 'journal'] as ScreenId[])('shows exactly five named phone buttons with %s current', async screen => {
    await router.push({ name: screen })
    await flushPromises()
    expect(labels(phone())).toEqual(phoneLabels)
    for (const label of phoneLabels) {
      const button = getByRole(phone(), 'button', { name: label })
      expect(button.querySelector('.tab-label')?.textContent).toBe(label)
      expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
      expect(button.getAttribute('aria-current')).toBe(label.toLowerCase() === screen ? 'page' : null)
    }
  })

  it.each([false, true])('preserves desktop order and lists More destinations with plan enabled=%s', async enabled => {
    useReadingPlan().enabled = enabled
    await flushPromises()
    const expectedDesktop = enabled ? ['Read', 'Plan', ...desktopLabels.slice(1)] : desktopLabels
    expect(labels(desktop())).toEqual(expectedDesktop)
    for (const label of expectedDesktop) {
      expect(getByRole(desktop(), 'button', { name: label })).toBeTruthy()
    }
    expect(labels(phone())).toEqual(phoneLabels)
    const button = more()
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('aria-haspopup')).toBe('dialog')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(queryByRole(document.body, 'dialog')).toBeNull()
    await openMore()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const expectedRows = moreItems.slice(0, enabled ? 4 : 3).map(([label]) => label)
    expect(labels(sheet())).toEqual([...expectedRows, 'Close'])
    for (const label of expectedRows) {
      expect(getByRole(sheet(), 'button', { name: label })).toBeTruthy()
    }
    fireEvent.click(getByRole(sheet(), 'button', { name: 'Close' }))
    await flushPromises()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(queryByRole(document.body, 'dialog')).toBeNull()
  })

  it.each(moreItems)('choosing %s navigates to %s and closes More', async (label, id) => {
    useReadingPlan().enabled = true
    await flushPromises()
    const go = vi.spyOn(useUi(), 'go')
    const button = await openMore()
    fireEvent.click(getByRole(sheet(), 'button', { name: label }))
    await flushPromises()
    expect(go).toHaveBeenCalledExactlyOnceWith(id)
    expect(router.currentRoute.value.name).toBe(id)
    expect(queryByRole(document.body, 'dialog')).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it.each(moreItems)('marks More current when %s is the active destination', async (label, id) => {
    useReadingPlan().enabled = true
    await router.push({ name: id })
    await flushPromises()
    expect(more().classList.contains('active')).toBe(true)
    expect(more().getAttribute('aria-current')).toBe('page')
    expect(phone().querySelectorAll('[aria-current="page"]')).toHaveLength(1)
    await openMore()
    expect(getByRole(sheet(), 'button', { name: label }).getAttribute('aria-current')).toBe('page')
  })

  it.each(['Escape', 'backdrop'])('%s closes the sheet and restores focus to More', async method => {
    const button = await openMore()
    const dialog = sheet()
    expect(document.activeElement).toBe(getByRole(dialog, 'button', { name: 'Settings' }))
    if (method === 'Escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    else fireEvent.click(dialog)
    await flushPromises()
    expect(queryByRole(document.body, 'dialog')).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button)
  })
})
