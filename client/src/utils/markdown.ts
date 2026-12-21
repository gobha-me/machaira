import MarkdownIt, { type Env } from 'markdown-it'
import { citationCandidates, findDisplayReferenceCandidates, type StudyCitation, type ScriptureTarget } from '@machaira/scripture'

export interface MarkdownRenderOptions {
  scriptureLinks?: boolean
  // null means the chapter is still unknown.
  verifyReference?: (target: ScriptureTarget) => boolean | null | 'failed'
  citations?: StudyCitation[]
}

const explicitScheme = /^([a-z][a-z0-9+.-]*):/i
const externalHttpUrl = /^(?:https?:)?\/\//i
const safeSchemes = new Set(['http', 'https', 'mailto'])

const markdown = new MarkdownIt({
  html: false,
  linkify: false,
  typographer: false
})

type MarkdownEnvironment = Env & MarkdownRenderOptions & { outside: Map<number, string> }

// Keep code and ordinary links intact. In verified replies the reader owns citation
// destinations, even if a provider supplied its own Markdown URL.
markdown.core.ruler.after('inline', 'scripture_references', (state) => {
  const { scriptureLinks, verifyReference, citations, outside } = state.env as MarkdownEnvironment
  if (!scriptureLinks) return
  let occurrence = 0
  const unsourced = new Set(citations?.filter(c => c.sourceId === null).map(c => c.label))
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
          if (token.type === 'text' && citationCandidates(token.content).length) citation = true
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
        for (const match of verifyReference ? citationCandidates(child.content) : findDisplayReferenceCandidates(child.content)) {
          if (!match.target && (!verifyReference || match.reason === 'cross-chapter')) continue
          if (match.start > cursor) {
            const text = new state.Token('text', '', 0)
            text.content = child.content.slice(cursor, match.start)
            rewritten.push(text)
          }
          cursor = match.end
          occurrence++
          const verified = match.target && verifyReference ? verifyReference(match.target) : true
          if (!match.target || verified !== true) {
            const text = new state.Token('text', '', 0)
            text.content = match.label
            if (verified !== null && (!citations || verified !== 'failed')) text.content += ' (unverified)'
            if (citations) {
              const status = new state.Token('span_open', 'span', 1)
              status.attrSet('class', 'citation-status')
              status.attrSet('role', 'img')
              status.attrSet('aria-label', match.label + (verified === null ? ', pending verification' : ', unverified reference'))
              if (verified === null || verified === 'failed') {
                status.attrSet('data-status', verified === null ? ' (pending)' : ' (unverified)')
              }
              rewritten.push(status, text, new state.Token('span_close', 'span', -1))
            } else rewritten.push(text)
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
          rewritten.push(open)
          if (citations) {
            const labelOpen = new state.Token('span_open', 'span', 1)
            labelOpen.attrSet('class', 'citation-label')
            const icon = new state.Token('span_open', 'span', 1)
            icon.attrSet('class', 'citation-book')
            icon.attrSet('aria-hidden', 'true')
            rewritten.push(labelOpen, icon, new state.Token('span_close', 'span', -1),
              label, new state.Token('span_close', 'span', -1))
          } else {
            rewritten.push(label)
          }
          rewritten.push(new state.Token('link_close', 'a', -1))
          if (unsourced.has(match.label)) {
            const tag = new state.Token('text', '', 0)
            tag.content = ' (not from sources)'
            rewritten.push(tag)
            outside.set(occurrence, match.label)
          }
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

export function renderWithCitations(source: string, options: MarkdownRenderOptions) {
  const outside = new Map<number, string>()
  const environment: MarkdownEnvironment = { ...options, outside }
  return { html: markdown.render(source, environment), outside }
}

export function renderMarkdown(source: string, options: MarkdownRenderOptions = {}): string {
  return renderWithCitations(source, options).html
}
