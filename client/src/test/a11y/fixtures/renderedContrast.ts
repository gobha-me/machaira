import type { Locator } from '@playwright/test'

function luminance(color: string): number {
  const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color)
  if (!match) throw new Error(`Expected opaque computed RGB, got ${color}`)
  const [r, g, b] = match.slice(1).map(channel => {
    const srgb = Number(channel) / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

export async function measuredContrast(label: Locator) {
  const colors = await label.evaluate(node => {
    const foreground = getComputedStyle(node).color
    for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
      const background = getComputedStyle(ancestor).backgroundColor
      if (background !== 'rgba(0, 0, 0, 0)') return { foreground, background }
    }
    throw new Error('No rendered background behind label')
  })
  const a = luminance(colors.foreground)
  const b = luminance(colors.background)
  return { ...colors, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }
}
