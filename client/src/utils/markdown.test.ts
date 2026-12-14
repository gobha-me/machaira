import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

describe('Markdown rendering', () => {
  it('renders the supported prose and code structures', () => {
    const html = renderMarkdown(`# Heading

Paragraph with **bold**, *emphasis*, and \`inline code\`.

- first
- second

1. one
2. two

> quoted

\`\`\`ts
const answer = 42
\`\`\``)

    expect(html).toContain('<h1>Heading</h1>')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<em>emphasis</em>')
    expect(html).toContain('<code>inline code</code>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<ol>')
    expect(html).toContain('<blockquote>')
    expect(html).toContain('<pre><code class="language-ts">const answer = 42')
  })

  it('keeps raw HTML inert and rejects unsafe or unknown protocols', () => {
    const html = renderMarkdown(`<script>alert('no')</script>

<span onclick="alert('no')">unsafe HTML</span>

[javascript](javascript:alert(1))
[data](data:text/html,unsafe)
[file](file:///tmp/secret)
[custom](custom:payload)
[entity](jav&#x61;script:alert(1))
[encoded](javascript%3Aalert(1))
[control](java%0ascript:alert(1))

![remote](https://example.com/tracker.png)`)

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<span onclick=')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('href="data:')
    expect(html).not.toContain('href="file:')
    expect(html).not.toContain('href="custom:')
    expect(html).not.toContain('href="javascript%3A')
    expect(html).not.toContain('href="java%0a')
    expect(html).toContain('&lt;script&gt;')
  })

  it.each([
    'Service 10:30', 'Ratio 3:1', 'Westminster Confession 1:6', 'Article 2:4', 'Monday 10:30', 'Verse 3:16', 'Lunch 12:30',
    'Worship 10:30', 'Mass 9:00', 'Sermon 11:00', 'Prayer 7:30', 'Vespers 6:00', 'Figure 2:1', 'Table 3:4'
  ])(
    'preserves ordinary prose and provider links for %s',
    label => {
      const source = `${label} and [${label}](https://example.org/page)`
      const html = renderMarkdown(source, { scriptureLinks: true, verifyReference: () => false })
      expect(html).toEqual(renderMarkdown(source))
      expect(html).toContain('href="https://example.org/page"')
    }
  )

  it.each(['John 3:16', 'Read John 3:16 for context'])(
    'replaces the provider link with a reader link only around the citation in "%s"',
    label => {
      const html = renderMarkdown(`[${label}](https://example.org/page)`, {
        scriptureLinks: true, verifyReference: () => true
      })
      const link = '<a href="#" class="scripture-reference" data-scripture-book="John" data-scripture-chapter="3" data-scripture-verse-start="16" data-scripture-verse-end="16">John 3:16</a>'
      expect(html).toBe(`<p>${label.replace('John 3:16', link)}</p>\n`)
    }
  )

  it.each([
    [null, 'John 3:16'],
    [false, 'John 3:16 (unverified)'],
    ['failed', 'John 3:16 (unverified)']
  ] as const)('removes the provider URL when verification returns %s', (result, expected) => {
    const html = renderMarkdown('[John 3:16](https://example.org/page)', {
      scriptureLinks: true, verifyReference: () => result
    })
    expect(html).toBe(`<p>${expected}</p>\n`)
  })

  it('flags invented books and malformed references while leaving cross-chapter ranges plain', () => {
    const html = renderMarkdown('Book of Imaginary 1:2, Enoch 2:3, Romans 8:38–9:1, [John 3:1–4:2](https://example.org), John 0:1.', {
      scriptureLinks: true, verifyReference: () => true
    })
    expect(html).toBe('<p>Book of Imaginary 1:2 (unverified), Enoch 2:3 (unverified), Romans 8:38–9:1, John 3:1–4:2, John 0:1 (unverified).</p>\n')
  })

  it('opens external web links safely while preserving local and mail links', () => {
    const html = renderMarkdown(`[web](https://example.com/path)
[protocol relative](//example.com/path)
[local](/journal)
[fragment](#notes)
[mail](mailto:reader@example.com)`)

    expect(html).toContain('href="https://example.com/path" target="_blank" rel="noopener noreferrer"')
    expect(html).toContain('href="//example.com/path" target="_blank" rel="noopener noreferrer"')
    expect(html).toContain('<a href="/journal">local</a>')
    expect(html).toContain('<a href="#notes">fragment</a>')
    expect(html).toContain('<a href="mailto:reader@example.com">mail</a>')
  })

  it('linkifies only ordinary Scripture text when explicitly enabled', () => {
    const html = renderMarkdown(`Read Gen 1:1–3 and **1 Cor 13:4-7**.

[John 3:16](https://example.com/reference) and \`Psalm 1:1\`.

\`\`\`
Romans 8:1
\`\`\``, { scriptureLinks: true })

    expect(html).toContain('data-scripture-book="Gen"')
    expect(html).toContain('data-scripture-verse-end="3"')
    expect(html).toContain('data-scripture-book="1Cor"')
    expect(html.match(/data-scripture-book=/g)).toHaveLength(2)
    expect(html).toContain('<a href="https://example.com/reference" target="_blank" rel="noopener noreferrer">John 3:16</a>')
    expect(html).toContain('<code>Psalm 1:1</code>')
    expect(html).toContain('<pre><code>Romans 8:1')
  })

  it('leaves Scripture text unchanged unless linkification is requested', () => {
    expect(renderMarkdown('John 3:16')).toBe('<p>John 3:16</p>\n')
  })
})
