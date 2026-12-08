import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const client = fileURLToPath(new URL('../', import.meta.url))
const fontDir = join(client, 'public/fonts')
const read = (path: string) => readFileSync(join(client, path), 'utf8')

const ranges = {
  latin: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
  'latin-ext': 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF'
}

// Pin the original Google-served font bytes and the corresponding upstream OFL files.
const checksums = {
  'instrument-sans-v4-latin-ext-italic.woff2': '2c2d6eb042595041b9e9077ca76962ef3b8dabd7e50169a47de343a24cec05f6',
  'instrument-sans-v4-latin-italic.woff2': '77210cdde0281b5ecb0d592e063a98656f1bc36993a3b98f506eb91ff4a433a5',
  'instrument-sans-v4-latin-ext-normal.woff2': 'c4fcfea41f2c1cfeea9211fa43679845454a1d0e0d7e95e069c7e73c4ae302d2',
  'instrument-sans-v4-latin-normal.woff2': '2ee17598a98d8a59e4df8152d015bec9ab8e4d5672cc0ab42bef806b568e3971',
  'newsreader-v26-latin-ext-italic.woff2': 'bb24f6648f75d909eb74535916015c97ef72a1344e532ec7bbaf3f80eb6f389f',
  'newsreader-v26-latin-italic.woff2': '5dfcd10d24af8c82927ba57f7983dd997f7b200594c09c35a1b1ed9fc4597506',
  'newsreader-v26-latin-ext-normal.woff2': '45683de03de37187604102316c0b42c0cb2d8dc9c4140a20ad471c3148cc1278',
  'newsreader-v26-latin-normal.woff2': '6e4f2958c3a7c4a80acde4e5a679abe7e01bc1e30b92be3c7a8b696ef401d101',
  'InstrumentSans-OFL.txt': '9e27a72ed30eb49a08678f6a5d6ed98ec7ba5368f541637ee0683ec9134ef966',
  'Newsreader-OFL.txt': 'fdfad38143ec470553cae82a1e45320bdd1b9ec70415d37bd0171051d8a4ded8',
  'AtkinsonHyperlegible-OFL.txt': 'e137caeef2ff7c04fbf87078ad09cf3dcba8a3a58a4aa4e2f399d42c50bc4b18',
  'Lexend-OFL.txt': 'cdfed8f91b0660b004befb744757918b7c7d40dc2201b6c6d0a86b2fab9408f8',
  'OpenDyslexic-OFL.txt': 'caafcccfb70fc72458fcbda812ec8f0a06cb300cbabb87eabbb30b946124394b',
  'atkinson-hyperlegible-latin-400-italic.woff2': 'bc8825fd435d4aa8e31449937826d583a7daaae15a83832c91b38375131ebf08',
  'atkinson-hyperlegible-latin-400-normal.woff2': 'd64ba838ef5472bba248620ec4fd8b5aa7cf0db2908e0bb230600caf279ba7bc',
  'atkinson-hyperlegible-latin-700-italic.woff2': '73e0c9e1e284128dda599558f7c15bd5f3c056442c31dfae950528a16b3835cf',
  'atkinson-hyperlegible-latin-700-normal.woff2': '140e2bd25a7315c8a062508391426b0d8c3297400c947b8d847be28f73a199f0',
  'atkinson-hyperlegible-latin-ext-400-italic.woff2': '90d887d541fe6e912d15f826aae6ca1190efcf172b65401704472475ed771049',
  'atkinson-hyperlegible-latin-ext-400-normal.woff2': '61eeb0eb8b881a84d069e67be1723f5b353b0b9b866ad8e7ad9dba66cdc4dabd',
  'atkinson-hyperlegible-latin-ext-700-italic.woff2': '43471ea6265ba9619c8c12d3f9f53c9e1741fa3af69f6b658100a841b09398c8',
  'atkinson-hyperlegible-latin-ext-700-normal.woff2': '840ced16f975d8abc2594b436d0206649e0c2a7327e36750ff849d3d37c3c02e',
  'lexend-latin-ext-wght-normal.woff2': 'b5d815d42066da25e5894bdfe47a415e1f79ef436486e3f843b475806d2e613c',
  'lexend-latin-wght-normal.woff2': 'b7e7538f59bff1812841d7627f8e49e70fe86438f9f7b397a028c0d05301c874',
  'lexend-vietnamese-wght-normal.woff2': 'aab0b318aab11e9f0bcd21ff9d2b0ff6ad7a3f061a071b53af670d4749d2cba2',
  'opendyslexic-400-italic.woff2': 'b18685dcb99b4ba903549d215c0ae2ab39a5087097614fd4100ae6d387332b47',
  'opendyslexic-400-normal.woff2': '0441bc21071e42db57c217f93fbc48d3b55a2987c02814c94dc93621c42e8695',
  'opendyslexic-700-italic.woff2': 'd055755690b99774a69e90600d1efc60b99ce05b3092155165609453b4b81c34',
  'opendyslexic-700-normal.woff2': 'b534a0b84ef3cca941ebdb506ce3f4e0010aa4ef881271bac8b6959dbf694fbf'
}

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? filesIn(path) : [path]
  })
}

describe('self-hosted fonts', () => {
  it('preloads only the local Newsreader normal Latin font and never contacts Google Fonts', () => {
    const html = read('index.html')
    expect(html).not.toMatch(/googleapis|gstatic|preconnect/i)
    const links = [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<link\b[^>]*>/gi)]
      .map(([tag]) => Object.fromEntries([...tag.slice(5, -1).matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)]
        .map(([, name, double, single, bare]) => [name.toLowerCase(), double ?? single ?? bare ?? ''])))
    const preloads = links.filter(link => link.rel?.toLowerCase().split(/\s+/).includes('preload'))
    expect(preloads).toHaveLength(1)
    expect(preloads[0]).toMatchObject({
      rel: 'preload', as: 'font', type: 'font/woff2', href: '/fonts/newsreader-v26-latin-normal.woff2',
      crossorigin: expect.stringMatching(/^(?:anonymous)?$/)
    })
  })

  it('preserves the exact eight default faces and declares only the pinned optional faces', () => {
    const css = read('src/fonts.css').replace(/\/\*[\s\S]*?\*\//g, '')
    const blocks = [...css.matchAll(/@font-face\s*\{([^{}]*)\}/gi)]
    expect(blocks).toHaveLength(23)
    expect(css.match(/@font-face\b/gi)).toHaveLength(23)
    const faces = blocks.map(([, body]) => {
      const declarations = body.split(';').map(value => value.trim()).filter(Boolean)
      const descriptors = Object.fromEntries(declarations.map(value => {
        const colon = value.indexOf(':')
        return [value.slice(0, colon).trim(), value.slice(colon + 1).trim()]
      }))
      expect(Object.keys(descriptors)).toHaveLength(declarations.length)
      return descriptors
    })
    const expected = Object.entries({ 'Instrument Sans': 'instrument-sans-v4', Newsreader: 'newsreader-v26' })
      .flatMap(([family, prefix]) => ['normal', 'italic'].flatMap(style =>
        Object.entries(ranges).map(([subset, range]) => {
          const name = `${prefix}-${subset}-${style}.woff2`
          expect(existsSync(join(fontDir, name)), name).toBe(true)
          return {
            'font-family': `'${family}'`, 'font-style': style, 'font-weight': '400 700',
            ...(family === 'Instrument Sans' ? { 'font-stretch': '100%' } : {}),
            'font-display': 'swap', src: `url('/fonts/${name}') format('woff2')`, 'unicode-range': range
          }
        })))
    const defaultFaces = faces.filter(face => ["'Instrument Sans'", "'Newsreader'"].includes(face['font-family']))
    expect(defaultFaces).toHaveLength(8)
    expect(defaultFaces).toEqual(expect.arrayContaining(expected))
    expect(defaultFaces.map(face => face['unicode-range']).join(' ')).not.toMatch(/U\+1EA0-1EF9|U\+0102-0103/i)
    const fontsourceRange = (subset: keyof typeof ranges) => ranges[subset].replace(/, /g, ',').replace('U+20AD-20C4', 'U+20AD-20C0')
    const atkinson = [400, 700].flatMap(weight => ['normal', 'italic'].flatMap(style =>
      (['latin', 'latin-ext'] as const).map(subset => ({
        'font-family': "'Atkinson Hyperlegible'", 'font-style': style, 'font-weight': String(weight),
        'font-display': 'swap', src: `url('/fonts/atkinson-hyperlegible-${subset}-${weight}-${style}.woff2') format('woff2')`,
        'unicode-range': fontsourceRange(subset)
      }))))
    const lexend = (['latin', 'latin-ext', 'vietnamese'] as const).map(subset => ({
      'font-family': "'Lexend'", 'font-style': 'normal', 'font-weight': '100 900',
      'font-display': 'swap', src: `url('/fonts/lexend-${subset}-wght-normal.woff2') format('woff2')`,
      'unicode-range': subset === 'vietnamese'
        ? 'U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB'
        : fontsourceRange(subset)
    }))
    const dyslexic = [400, 700].flatMap(weight => ['normal', 'italic'].map(style => ({
      'font-family': "'OpenDyslexic'", 'font-style': style, 'font-weight': String(weight),
      'font-display': 'swap', src: `url('/fonts/opendyslexic-${weight}-${style}.woff2') format('woff2')`
    })))
    expect(faces).toEqual(expect.arrayContaining([...expected, ...atkinson, ...lexend, ...dyslexic]))
  })

  it.each(Object.entries(checksums))('preserves the SHA-256 of %s', (name, sha256) => {
    const bytes = readFileSync(join(fontDir, name))
    if (name.endsWith('.woff2')) expect(bytes.subarray(0, 4).toString('ascii'), name).toBe('wOF2')
    expect(createHash('sha256').update(bytes).digest('hex'), name).toBe(sha256)
  })

  it('ships only WOFF2 font files and documents every vendored font and license', () => {
    const files = filesIn(fontDir).map(path => relative(fontDir, path))
    expect(files.filter(name => /\.(ttf|otf|woff)$/i.test(name))).toEqual([])
    expect(files.filter(name => /\.woff2$|OFL\.txt$/i.test(name)).sort()).toEqual(Object.keys(checksums).sort())
    const readme = read('public/fonts/README.md')
    for (const name of Object.keys(checksums)) expect(readme).toContain(name)
  })

  it('uses the shared Newsreader scripture token rather than Cormorant', () => {
    const sources = filesIn(join(client, 'src')).filter(path => {
      const name = relative(join(client, 'src'), path)
      return !name.startsWith('test/') && !/\.(test|spec|audit)\.[^/]+$/.test(name)
    })
    for (const path of [...sources, join(client, 'index.html')]) {
      expect(readFileSync(path, 'utf8'), relative(client, path)).not.toMatch(/Cormorant/i)
    }
    const styles = read('src/styles.css')
    expect(styles).toMatch(/:root\s*\{[^}]*--font-scripture:\s*'Newsreader',\s*Georgia,\s*serif;/)
    expect(styles).toMatch(/\.serif\s*\{[^}]*font-family:\s*var\(--font-scripture\);/)
    expect(read('src/App.vue')).toMatch(/\.personal-error-card h1\s*\{[^}]*font-family:\s*var\(--font-scripture\);/)
    expect(read('src/components/MarkdownContent.vue')).toMatch(/\.markdown-content :deep\(h6\)\s*\{[^}]*font-family:\s*var\(--font-scripture\);/)
  })
})
