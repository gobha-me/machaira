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

export function contrastRatio(foreground: string, background: string): number {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

export async function measuredContrast(label: Locator) {
  const colors = await label.evaluate(node => {
    const foreground = getComputedStyle(node).color
    // The nearest background may be a translucent color-mix. Composite real
    // computed colors in paint order over the nearest opaque ancestor.
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable for rendered color measurement')
    const layers: string[] = []
    for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor)
      if (style.backgroundImage !== 'none') throw new Error('Contrast helper requires solid-color backgrounds')
      const background = style.backgroundColor
      if (background === 'rgba(0, 0, 0, 0)') continue
      layers.push(background)
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = background
      context.fillRect(0, 0, 1, 1)
      if (context.getImageData(0, 0, 1, 1).data[3] === 255) break
    }
    context.clearRect(0, 0, 1, 1)
    for (const layer of layers.reverse()) {
      context.fillStyle = layer
      context.fillRect(0, 0, 1, 1)
    }
    const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data
    if (alpha !== 255) throw new Error('No opaque rendered background behind label')
    return { foreground, background: `rgb(${r}, ${g}, ${b})` }
  })
  return { ...colors, ratio: contrastRatio(colors.foreground, colors.background) }
}
