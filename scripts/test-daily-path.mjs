// Real HTTP smoke test for a fresh, isolated local machaira container.
// The small KJV John 3 fixture is public-domain text in SWORD RawText format,
// with an OSIS word tag to exercise the normal reader markup pipeline.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fixtureZip } from '../server/test/fixtures/sword-import/zip.ts'

assert.ok(process.argv[2], 'Pass the isolated daily-path container URL')
const origin = new URL(process.argv[2])
assert.equal(origin.protocol, 'http:')
assert.equal(origin.hostname, '127.0.0.1', 'Daily path must only target the isolated loopback test server')
assert.equal(origin.pathname, '/')
assert.ok(!origin.username && !origin.password && !origin.search && !origin.hash)
const moduleName = 'DailyPathKJV'
const reference = `John 3:16 · ${moduleName}`

function scriptureFixture() {
  // The same six-byte RawText index format as server/test/fixtures/study-sword.ts.
  // John 1:1 is record 2975; John 3:16 follows 51 + 25 verses, 2
  // chapter-heading records, and 15 verses.
  const recordSize = 6
  const index = Buffer.alloc(8246 * recordSize)
  const johnOneOne = 2975
  const johnThreeOne = johnOneOne + 51 + 25 + 2
  // SWORD detects a book/chapter from its first verse, so include those keys.
  const verses = [
    [johnOneOne, 'In the beginning was the Word, and the Word was with God, and the Word was God.'],
    [johnThreeOne, 'There was a man of the Pharisees, named Nicodemus, a ruler of the Jews:'],
    [johnThreeOne + 15, 'For <w lemma="strong:G2316">God</w> so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.'],
    [johnThreeOne + 16, 'For God sent not his Son into the world to condemn the world; but that the world through him might be saved.']
  ]
  const texts = []
  let offset = 0
  for (const [record, content] of verses) {
    const text = Buffer.from(content)
    index.writeUInt32LE(offset, record * recordSize)
    index.writeUInt16LE(text.length, record * recordSize + 4)
    texts.push(text)
    offset += text.length
  }
  const path = 'modules/texts/rawtext/dailypathkjv'
  const config = Buffer.from([
    `[${moduleName}]`,
    `DataPath=./${path}/`,
    'ModDrv=RawText',
    'Versification=KJV',
    'SourceType=OSIS',
    'GlobalOptionFilter=OSISStrongs',
    'Encoding=UTF-8',
    'Lang=en',
    'Description=Daily-path smoke fixture (KJV John excerpts)',
    'DistributionLicense=Public Domain',
    ''
  ].join('\n'))
  return fixtureZip([
    ['mods.d/dailypathkjv.conf', config],
    [`${path}/ot`, Buffer.alloc(0)],
    [`${path}/ot.vss`, Buffer.alloc(24115 * recordSize)],
    [`${path}/nt`, Buffer.concat(texts)],
    [`${path}/nt.vss`, index]
  ])
}

async function request(method, path, { cookie, body, status = 200 } = {}) {
  const headers = new Headers()
  if (cookie) headers.set('cookie', cookie)
  let requestBody
  if (body instanceof FormData) requestBody = body
  else if (body !== undefined) {
    headers.set('content-type', 'application/json')
    requestBody = JSON.stringify(body)
  }
  const response = await fetch(new URL(path, origin), {
    method, headers, body: requestBody, signal: AbortSignal.timeout(90_000)
  })
  // Never print session cookies or passwords, even when an assertion fails.
  assert.equal(response.status, status, `${method} ${path} returned ${response.status}, expected ${status}`)
  const json = response.status === 204 ? null : await response.json()
  return { json, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] }
}

async function login(credentials, id) {
  const session = await request('POST', '/api/auth/login', { body: credentials })
  assert.ok(session.cookie, 'Login should return a session cookie')
  const { json } = await request('GET', '/api/auth/status', { cookie: session.cookie })
  assert.equal(json.state, 'authenticated')
  assert.equal(json.user.id, id)
  assert.equal(json.user.username, credentials.username)
  return session.cookie
}

const credentials = { username: 'DailyPathOwner', password: randomBytes(24).toString('hex') }
assert.equal((await request('GET', '/api/auth/status')).json.state, 'bootstrap', 'Expected a fresh disposable database')
const { json: account } = await request('POST', '/api/auth/bootstrap', { body: credentials, status: 201 })
assert.ok(account.user.id, 'Account creation should return an id')
const id = account.user.id
let cookie = await login(credentials, id)
console.log('Daily path: account created and authenticated session verified')

const upload = new FormData()
upload.append('file', new Blob([scriptureFixture()], { type: 'application/zip' }), 'daily-path.zip')
const { json: imported } = await request('POST', '/api/sources/import', { cookie, body: upload })
assert.deepEqual(imported.modules, [moduleName])
const { json: chapter } = await request('GET', `/api/read/${moduleName}/John/3`, { cookie })
assert.equal(chapter.module, moduleName)
assert.equal(chapter.book, 'John')
assert.equal(chapter.chapter, 3)
assert.ok(Array.isArray(chapter.verses) && chapter.verses.length > 0, 'John 3 should contain verses')
const verse = chapter.verses.find(item => item.n === 16)
assert.match(verse?.text ?? '', /^For God so loved the world,/)
assert.ok(verse.segments.some(segment => segment.kind === 'word' && segment.text === 'God' && segment.strongs.includes('G2316')), 'Fixture word markup should be parsed into a structured segment')
assert.match(chapter.verses.find(item => item.n === 17)?.text ?? '', /^For God sent not his Son/)
for (const { text } of chapter.verses) assert.doesNotMatch(text, /<w\b|\{a\}|&#/i, 'Reader text must not expose raw markup')
console.log('Daily path: installed fixture and read John 3 with clean text')

const cursor = { moduleName, book: 'John', chapter: 3, updated_at: Date.now() }
assert.deepEqual((await request('PUT', '/api/me/reading-cursor', { cookie, body: cursor })).json, cursor)
await request('POST', '/api/auth/logout', { cookie, status: 204 })
cookie = await login(credentials, id)
assert.deepEqual((await request('GET', '/api/me/reading-cursor', { cookie })).json, cursor)
console.log('Daily path: reading position restored in a new session')

const noteSeed = { title: 'Daily-path note', body: 'Remember this passage.', tags: [], refs: [reference] }
const { json: created } = await request('POST', '/api/notes', { cookie, body: noteSeed, status: 201 })
assert.ok(created.note.id, 'Note creation should return an id')
const noteId = created.note.id
const { json: journal } = await request('GET', '/api/notes', { cookie })
const note = journal.notes.find(item => item.id === noteId)
assert.ok(note, 'Created note should be in the journal')
for (const [key, value] of Object.entries(noteSeed)) assert.deepEqual(note[key], value)
await request('DELETE', `/api/notes/${encodeURIComponent(noteId)}`, { cookie, status: 204 })
assert.ok(!(await request('GET', '/api/notes', { cookie })).json.notes.some(item => item.id === noteId), 'Deleted note should be absent')
console.log('Daily path: verse note created, retrieved, and deleted')

await request('POST', '/api/auth/logout', { cookie, status: 204 })
await request('GET', '/api/me/reading-cursor', { cookie, status: 401 })
console.log('Daily path: logout revoked the session; all checks passed')
