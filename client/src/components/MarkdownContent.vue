<script setup lang="ts">
import type { ScriptureTarget } from '@machaira/scripture'
import { computed, ref, watch } from 'vue'
import { renderWithCitations, type MarkdownRenderOptions } from '../utils/markdown'

const props = withDefaults(defineProps<MarkdownRenderOptions & { source: string }>(), {
  scriptureLinks: false
})
const emit = defineEmits<{
  (event: 'open-scripture', target: ScriptureTarget): void
  (event: 'outside-citation', index: number, label: string): void
}>()
const rendered = computed(() => renderWithCitations(props.source, props))

watch(rendered, ({ outside }) => {
  for (const [index, label] of outside) emit('outside-citation', index, label)
}, { immediate: true })

const content = ref<HTMLElement | null>(null)

// Study partner lines are 20.8px apart. Centre a stack of 24px targets on
// each run of consecutive citation lines without moving the text itself.
function positionTargets(root: HTMLElement) {
  const rows: { centre: number; links: { link: HTMLElement; box: DOMRect }[] }[] = []
  const links = root.querySelectorAll<HTMLElement>('a.scripture-reference')
  // Retry at the natural line height after a resize or font change.
  for (const link of links) link.style.removeProperty('min-height')
  for (const link of links) {
    const box = link.getBoundingClientRect()
    const centre = box.top + box.height / 2
    const last = rows.at(-1)
    if (last && Math.abs(centre - last.centre) < 1) last.links.push({ link, box })
    else rows.push({ centre, links: [{ link, box }] })
  }
  const spacing = 24
  for (let start = 0; start < rows.length;) {
    let end = start
    while (rows[end + 1] && rows[end + 1].centre - rows[end].centre < spacing) end++
    const middle = (rows[start].centre + rows[end].centre) / 2
    // Beyond four rows, vertical offsets would encroach on the glyphs.
    // Stagger 24px squares horizontally instead, keeping the whole label active.
    const stagger = end - start >= 4
    const run = rows.slice(start, end + 1)
    // Place links with the least room on the right first. A short link on
    // the next line can then claim its space before a longer one above it.
    const targets = run.flatMap(({ links }, row) => links.map(item => ({ ...item, row, left: item.box.left })))
    let fits = true
    if (stagger) {
      const occupied = run.map((): number[] => [])
      targets.sort((a, b) => a.box.right - b.box.right)
      for (const target of targets) {
        const { row, box } = target
        const nearby = occupied.slice(Math.max(0, row - 1), row + 2).flat().sort((a, b) => a - b)
        for (const x of nearby) {
          if (Math.abs(target.left - x) < spacing) target.left = x + spacing
        }
        if (target.left + spacing > box.right) {
          fits = false
          break
        }
        occupied[row].push(target.left)
      }
    }
    for (const { link, box, left, row } of targets) {
      const offset = Math.round(middle + (row - (end - start) / 2) * spacing) - run[row].centre
      // If no square fits within a label, give this run real vertical room.
      if (!fits) link.style.minHeight = spacing + 'px'
      link.style.setProperty('--target-left', (fits ? left - box.left : 0) + 'px')
      link.style.setProperty('--target-width', stagger && fits ? spacing + 'px' : '100%')
      link.style.setProperty('--target-offset', stagger ? '0px' : offset + 'px')
    }
    start = end + 1
  }
}

watch([content, rendered, () => props.citations], ([root, , citations], _, onCleanup) => {
  if (!root || !citations) return
  const links = root.querySelectorAll('a.scripture-reference')
  if (!links.length) return
  const reposition = () => positionTargets(root)
  const observer = new ResizeObserver(reposition)
  observer.observe(root)
  for (const link of links) observer.observe(link)
  document.fonts?.addEventListener('loadingdone', reposition)
  onCleanup(() => {
    observer.disconnect()
    document.fonts?.removeEventListener('loadingdone', reposition)
  })
}, { flush: 'post' })

function numericAttribute(link: HTMLAnchorElement, name: string): number | null {
  const raw = link.getAttribute(name)
  if (raw === null) return null
  const value = Number.parseInt(raw, 10)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function activateLink(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return
  const link = event.target.closest<HTMLAnchorElement>('a[data-scripture-book]')
  if (!link) return
  const book = link.dataset.scriptureBook
  const chapter = numericAttribute(link, 'data-scripture-chapter')
  if (!book || chapter === null) return
  event.preventDefault()
  const verseStart = numericAttribute(link, 'data-scripture-verse-start')
  const verseEnd = numericAttribute(link, 'data-scripture-verse-end')
  emit('open-scripture', { book, chapter, verseStart, verseEnd })
}
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html, vue/max-attributes-per-line, vuejs-accessibility/click-events-have-key-events, vuejs-accessibility/no-static-element-interactions -- Delegate native link clicks, including keyboard activation, from Markdown anchors; renderMarkdown escapes raw HTML and validates links. Keep the tag on one line for a local suppression. -->
  <div ref="content" class="markdown-content" @click="activateLink" v-html="rendered.html" />
</template>

<style scoped>
.markdown-content {
  min-width: 0;
  color: inherit;
  overflow-wrap: anywhere;
}
.markdown-content :deep(> :first-child) { margin-top: 0; }
.markdown-content :deep(> :last-child) { margin-bottom: 0; }
.markdown-content :deep(h1),
.markdown-content :deep(h2),
.markdown-content :deep(h3),
.markdown-content :deep(h4),
.markdown-content :deep(h5),
.markdown-content :deep(h6) {
  margin: 1.1em 0 0.45em;
  color: var(--ink);
  font-family: var(--font-scripture);
  font-weight: 600;
  line-height: 1.2;
}
.markdown-content :deep(h1) { font-size: 1.65em; }
.markdown-content :deep(h2) { font-size: 1.45em; }
.markdown-content :deep(h3) { font-size: 1.25em; }
.markdown-content :deep(h4),
.markdown-content :deep(h5),
.markdown-content :deep(h6) { font-size: 1.08em; }
.markdown-content :deep(p) { margin: 0.65em 0; }
.markdown-content :deep(ul),
.markdown-content :deep(ol) {
  margin: 0.65em 0;
  padding-left: 1.55em;
}
.markdown-content :deep(li + li) { margin-top: 0.3em; }
.markdown-content :deep(blockquote) {
  margin: 0.8em 0;
  padding: 0.1em 0 0.1em 0.9em;
  border-left: 3px solid color-mix(in oklab, var(--accent) 55%, var(--line));
  color: var(--muted);
}
.markdown-content :deep(blockquote > :first-child) { margin-top: 0; }
.markdown-content :deep(blockquote > :last-child) { margin-bottom: 0; }
.markdown-content :deep(a) {
  color: var(--accent);
  text-decoration-thickness: 1px;
  text-underline-offset: 0.14em;
}
.markdown-content :deep(.scripture-reference) {
  font-weight: 600;
  text-decoration-line: underline;
  text-decoration-style: solid;
}
.markdown-content :deep(.scripture-reference:has(.citation-book)) {
  position: relative;
  display: inline-block;
}
.markdown-content :deep(.scripture-reference:has(.citation-book)::before) {
  content: '';
  position: absolute;
  left: var(--target-left, 0px);
  width: var(--target-width, 100%);
  top: calc(50% - 12px + var(--target-offset, 0px));
  height: 24px;
  z-index: 1;
}
.markdown-content :deep(.citation-status) { position: relative; z-index: 2; }
.markdown-content :deep([data-status]::after) { content: attr(data-status); }
.markdown-content :deep(.citation-book) {
  display: inline-block;
  width: 1em;
  height: 1em;
  margin-right: .25em;
  vertical-align: -.15em;
  background: currentColor;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2'%3E%3Cpath d='M12 6Q7 3 2 5V20Q7 18 12 21Q17 18 22 20V5Q17 3 12 6V21'/%3E%3C/svg%3E") center / contain no-repeat;
}
.markdown-content :deep(code) {
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 0.08em 0.3em;
  background: var(--soft);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.88em;
  overflow-wrap: normal;
}
.markdown-content :deep(pre) {
  box-sizing: border-box;
  max-width: 100%;
  margin: 0.8em 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  padding: 0.8em;
  background: var(--soft);
  overflow-x: auto;
}
.markdown-content :deep(pre code) {
  border: 0;
  padding: 0;
  background: none;
  white-space: pre;
}
</style>
