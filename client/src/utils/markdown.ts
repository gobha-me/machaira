import MarkdownIt, { type Env } from 'markdown-it'
import { findDisplayReferenceCandidates, type ScriptureTarget } from '@machaira/scripture'

export interface MarkdownRenderOptions {
  scriptureLinks?: boolean
  // null means the chapter is still unknown.
  verifyReference?: (target: ScriptureTarget) => boolean | null
}

const explicitScheme = /^([a-z][a-z0-9+.-]*):/i
const externalHttpUrl = /^(?:https?:)?\/\//i
const safeSchemes = new Set(['http', 'https', 'mailto'])

const markdown = new MarkdownIt({
  html: false,
  linkify: false,
  typographer: false
})

type MarkdownEnvironment = Env & MarkdownRenderOptions

// Require an explicit book cue for unknown names so prose like "Service 10:30" stays intact.
// Only scan gaps so multi-word names like Song of Solomon take precedence.
function citationCandidates(text: string, verified: boolean) {
  const known = findDisplayReferenceCandidates(text)
  if (!verified) return known
  const candidates: typeof known = []
  let cursor = 0
  function appendUnknown(end: number) {
    const unknown = /\bBook\s+of\s+(?:[1-4]\s+)?[A-Z][a-z]{2,}\s+\d+:\d+(?:[–-]\d+)?\b/g
    for (const match of text.slice(cursor, end).matchAll(unknown)) {
      const start = cursor + match.index
      candidates.push({ start, end: start + match[0].length, label: match[0], target: null, reason: 'invalid' })
    }
  }
  for (const match of known) {
    appendUnknown(match.start)
    candidates.push(match)
    cursor = match.end
  }
  appendUnknown(text.length)
  return candidates
}

// Keep code and ordinary links intact. In verified replies the reader owns citation
// destinations, even if a provider supplied its own Markdown URL.
markdown.core.ruler.after('inline', 'scripture_references', (state) => {
  const { scriptureLinks, verifyReference } = state.env as MarkdownEnvironment
  if (!scriptureLinks) return
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue
    const rewritten: typeof block.children = []
    let linkDepth = 0
    let citationClose = -1
    for (const [index, child] of block.children.entries()) {
      if (index === citationClose) continue
      if (verifyReference && child.type === 'link_open') {
        let end = index + 1
        let citation = false
        while (end < block.children.length && block.children[end].type !== 'link_close') {
          const token = block.children[end++]
          if (token.type === 'text' && citationCandidates(token.content, true).length) citation = true
        }
        if (citation) {
          citationClose = end
          continue
        }
      }
      if (child.type === 'link_open') linkDepth += 1
      if (child.type !== 'text' || linkDepth > 0) {
        rewritten.push(child)
      } else {
        let cursor = 0
        for (const match of citationCandidates(child.content, !!verifyReference)) {
          if (!match.target && (!verifyReference || match.reason === 'cross-chapter')) continue
          if (match.start > cursor) {
            const text = new state.Token('text', '', 0)
            text.content = child.content.slice(cursor, match.start)
            rewritten.push(text)
          }
          cursor = match.end
          const verified = match.target && verifyReference ? verifyReference(match.target) : true
          if (!match.target || !verified) {
            const text = new state.Token('text', '', 0)
            text.content = verified === null ? match.label : match.label + ' (unverified)'
            rewritten.push(text)
            continue
          }
          const open = new state.Token('link_open', 'a', 1)
          open.attrSet('href', '#')
          open.attrSet('class', 'scripture-reference')
          open.attrSet('data-scripture-book', match.target.book)
          open.attrSet('data-scripture-chapter', String(match.target.chapter))
          if (match.target.verseStart !== null) {
            open.attrSet('data-scripture-verse-start', String(match.target.verseStart))
            open.attrSet('data-scripture-verse-end', String(match.target.verseEnd))
          }
          const label = new state.Token('text', '', 0)
          label.content = match.label
          rewritten.push(open, label, new state.Token('link_close', 'a', -1))
        }
        if (cursor < child.content.length) {
          const text = new state.Token('text', '', 0)
          text.content = child.content.slice(cursor)
          rewritten.push(text)
        }
      }
      if (child.type === 'link_close') linkDepth -= 1
    }
    block.children = rewritten
  }
})

// Images are deliberately outside the trusted display surface. Besides not being part of the
// supported Markdown contract, remote images could make viewing a note or response issue a
// third-party request without the user's intent.
markdown.disable('image')

markdown.validateLink = (url) => {
  let decoded: string
  try {
    decoded = decodeURIComponent(url.trim())
  } catch {
    return false
  }
  // eslint-disable-next-line no-control-regex -- Reject URL control characters before validating link schemes.
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return false
  const scheme = explicitScheme.exec(decoded)?.[1]?.toLowerCase()
  return !scheme || safeSchemes.has(scheme)
}

const defaultLinkOpen = markdown.renderer.rules.link_open
markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  const href = String(tokens[index].attrGet('href') ?? '')
  if (externalHttpUrl.test(href)) {
    tokens[index].attrSet('target', '_blank')
    tokens[index].attrSet('rel', 'noopener noreferrer')
  }
  return defaultLinkOpen
    ? defaultLinkOpen(tokens, index, options, env, self)
    : self.renderToken(tokens, index, options)
}

export function renderMarkdown(source: string, options: MarkdownRenderOptions = {}): string {
  const environment: MarkdownEnvironment = { ...options }
  return markdown.render(source, environment)
}
