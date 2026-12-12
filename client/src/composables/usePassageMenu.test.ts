// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { expect, it } from 'vitest'
import { usePassageMenu } from './usePassageMenu'
import { useReader } from '../stores/reader'
import { useSettings } from '../stores/settings'

it('names sorted highlight colours in E-ink and removes their background tints', () => {
  const pinia = createPinia()
  const reader = useReader(pinia)
  const settings = useSettings(pinia)
  reader.$patch({
    moduleName: 'WEB', book: 'Gen', chapter: 1, selectedVerse: 3,
    data: {
      module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1,
      verses: [1, 2, 3].map(n => ({ n, text: String(n), segments: [], notes: [], crossReferences: [] }))
    },
    highlights: { 'WEB/Gen/1/1': '#fe938a', 'WEB/Gen/1/2': '#0a0f7a' }
  })
  let menu: ReturnType<typeof usePassageMenu>
  const wrapper = mount({
    setup() {
      menu = usePassageMenu()
      return () => null
    }
  }, { global: { plugins: [pinia] } })
  try {
    expect(menu!.highlightPresentation(1)).toBeUndefined()
    expect(menu!.verseBg(1)).toBe('#fe938a')
    expect(menu!.verseBg(3)).toContain('color-mix')

    settings.theme = 'eink'
    reader.highlights['WEB/Exod/1/1'] = '#000000'
    expect(menu!.highlightPresentation(1)).toEqual({ underline: 'dashed', label: '[2]', colorName: 'Pink' })
    expect(menu!.highlightPresentation(2)).toEqual({ underline: 'solid', label: '[1]', colorName: 'Blue' })
    expect(menu!.highlightPresentation(3)).toBeUndefined()
    expect(menu!.verseBg(1)).toBe('transparent')
    expect(menu!.verseBg(3)).toBe('transparent')

    reader.highlights = {
      'WEB/Gen/1/1': 'rgba(201,162,39,0.25)',
      'WEB/Gen/2/1': '#fe938a',
      'KJV/Gen/1/1': '#0a0f7a'
    }
    expect(menu!.highlightPresentation(1)).toEqual({ underline: 'solid', label: null, colorName: 'Gold' })
  } finally { wrapper.unmount() }
})
