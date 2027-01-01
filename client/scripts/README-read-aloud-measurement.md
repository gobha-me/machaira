# Psalm 23 read-aloud measurement (#401)

**Measurement only, 2026-12-09.** No buffering or playback code was modified.
Main was `a071b9631a121ca96266fe93a368b8f25eef47ed`. The original stall's
voice/device was not specified and could not be reproduced as that voice.

## Environment

The original local Chromium/headless and full Chromium probes at 320 and
390 px returned zero browser speech voices, even after waiting for
`voiceschanged` and enabling Speech Dispatcher. No server TTS voice was
configured in the disposable local build (no user or production provider
configuration was consulted).

To obtain a real, supplemental browser measurement rather than invent
timings, an isolated Debian container supplied Speech Dispatcher 0.11.4-2
and eSpeak NG 1.51+dfsg-10+deb12u2 to the local Chromium 159.0.0.0
via a loopback-only connection. PulseAudio 16.1 used its real-time
`module-null-sink` (no sound emitted on the host, no host configuration
changes). The two selected English voices were `English (America) espeak-ng`
(en-US) and `English (Great Britain) espeak-ng` (en-GB), both reported as
local browser voices. These are newly provided representative local voices,
not claims about all eSpeak variants or the originally affected voice.

The actual six verses of public-domain CrossWire Geneva1599 v2.0 Psalm 23
were extracted through main's `readChapter` in a disposable native-enabled
checkout. Source [module details](https://www.crosswire.org/sword/modules/ModInfo.jsp?modName=Geneva1599),
raw ZIP SHA-256 `8eac71cd05fd8decced99609833cc492fa63fcaf957c1580f5b526ed7c08446c`.
The committed chapter fixture is the extracted reader payload. A production
client build was served on loopback; only API responses were fixture-mocked.
The actual Listen control, reader playback controller, browser utterances,
and speech engine ran unchanged. The harness rejected unexpected network
requests, incomplete/errored runs, different voices, or spoken text not
matching the six actual verses. No production access or live external
speech service calls.

## Results

Milliseconds, from actual Listen click to first native utterance start
(callback proxy for first audio), and each native utterance end to the
next start. Playback events were measured against a monotonic browser
clock; these are **not microphone/acoustic onset measurements**.

| Browser voice | Width | Run | First audio | 1→2 | 2→3 | 3→4 | 4→5 | 5→6 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| eSpeak America | 320 | 1 | 61 | 59 | 60 | 59 | 68 | 65 |
| eSpeak America | 320 | 2 | 63 | 60 | 60 | 60 | 61 | 58 |
| eSpeak America | 390 | 1 | 64 | 58 | 60 | 61 | 58 | 57 |
| eSpeak America | 390 | 2 | 62 | 60 | 57 | 60 | 57 | 57 |
| eSpeak Great Britain | 320 | 1 | 64 | 57 | 60 | 57 | 58 | 57 |
| eSpeak Great Britain | 320 | 2 | 62 | 59 | 57 | 61 | 57 | 56 |
| eSpeak Great Britain | 390 | 1 | 64 | 60 | 57 | 59 | 57 | 58 |
| eSpeak Great Britain | 390 | 2 | 62 | 59 | 57 | 59 | 58 | 57 |

All eight runs completed the six verses. First-audio callbacks were
61–64 ms; all 40 inter-verse gaps were 56–68 ms. **No prolonged stall was
observed with either of these local browser voices.** No buffering target
is proposed from these results, and #117's prompt first-verse behavior is
unchanged. The original voice/device and any configured server voice remain
unmeasured, so this is not evidence that those cannot stall. Raw measured
event durations per verse are recorded in
`fixtures/read-aloud-401-results.json`.

## Running the measurement again

Start a production preview on loopback:

```sh
npm -w client run build
npm -w client exec -- vite preview --host 127.0.0.1 --port 4178 --strictPort
```

With a locally working browser speech backend (for the isolated measurement
above, set `SPEECHD_ADDRESS` to that loopback Speech Dispatcher service), run:

```sh
node client/scripts/measure-read-aloud.mjs
```

The harness defaults to the two named eSpeak browser voices and two runs at
each width. Set `MEASUREMENT_VOICES` to pipe-separated exact local voice
URIs and `MEASUREMENT_REPEATS` to 1–5 to measure another available voice
with the same chapter. A missing voice is explicitly reported, not
simulated. The harness is manual-only and does not run in CI.

## Psalm 119 fixture for #546

The 176 verses in `fixtures/psalm119-geneva1599.json` come from the public-domain
[CrossWire Geneva1599 v2.0 SWORD module](https://www.crosswire.org/sword/modules/ModInfo.jsp?modName=Geneva1599).
The raw module archive has SHA-256
`8eac71cd05fd8decced99609833cc492fa63fcaf957c1580f5b526ed7c08446c`, the same
source used for Psalm 23.

From a disposable, native-enabled Machaira checkout, unpack that archive into
`server/data/sword/.sword`, then run from the repository root:

```sh
node --import tsx --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { readChapter } from './server/src/sword.ts'

const fixtures = 'client/scripts/fixtures'
const baseline = JSON.parse(await readFile(fixtures + '/psalm23-geneva1599.json', 'utf8'))
const psalm23 = await readChapter('Geneva1599', 'Ps', 23)
assert.deepEqual(psalm23?.verses, baseline.verses)
const psalm119 = await readChapter('Geneva1599', 'Ps', 119)
assert.deepEqual(psalm119?.verses.map(verse => verse.n), Array.from({ length: 176 }, (_, index) => index + 1))
assert.ok(psalm119.verses.every(verse => verse.text.trim()))
await writeFile(fixtures + '/psalm119-geneva1599.json', JSON.stringify({
  module: 'Geneva1599', book: 'Ps', bookName: 'Psalms', chapter: 119, verses: psalm119.verses
}, null, 2) + '\n')
JS
```
