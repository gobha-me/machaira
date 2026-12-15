import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AudioValidationError, normalizeRecordedAudio } from '../src/audio-normalizer.ts'

const recording = Buffer.from('recording')
const durationError = 'Recording duration must be between 1 ms and 60 seconds'

function validationError(message: string) {
  return (error: unknown) => {
    assert.ok(error instanceof AudioValidationError)
    assert.equal(error.message, message)
    return true
  }
}

describe('normalizeRecordedAudio input validation', () => {
  for (const duration of [0, -1, 60_001, 1.5, NaN, Infinity, -Infinity]) {
    it(`rejects a declared duration of ${duration} ms`, async () => {
      await assert.rejects(
        normalizeRecordedAudio(recording, 'audio/webm', duration),
        validationError(durationError)
      )
    })
  }

  for (const duration of [1, 60_000]) {
    it(`accepts a declared duration of ${duration} ms before checking for empty input`, async () => {
      await assert.rejects(
        normalizeRecordedAudio(Buffer.alloc(0), 'audio/webm', duration),
        validationError('Recording is empty')
      )
    })
  }

  for (const format of ['video/mp4', 'audio/webmx']) {
    it(`rejects unsupported recording format ${format}`, async () => {
      await assert.rejects(
        normalizeRecordedAudio(recording, format, 1000),
        validationError('Recording format is not supported')
      )
    })
  }

  for (const format of [
    'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg',
    'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/flac'
  ]) {
    it(`rejects empty recordings with supported format ${format}`, async () => {
      await assert.rejects(
        normalizeRecordedAudio(Buffer.alloc(0), format, 1000),
        validationError('Recording is empty')
      )
    })
  }

  it('checks duration before checking for empty input', async () => {
    await assert.rejects(
      normalizeRecordedAudio(Buffer.alloc(0), 'audio/webm', 0),
      validationError(durationError)
    )
  })

  it('checks format before checking for empty input', async () => {
    await assert.rejects(
      normalizeRecordedAudio(Buffer.alloc(0), 'video/mp4', 1000),
      validationError('Recording format is not supported')
    )
  })

  it('checks duration before format', async () => {
    await assert.rejects(
      normalizeRecordedAudio(recording, 'video/mp4', 0),
      validationError(durationError)
    )
  })

  it('accepts mixed-case WebM with codec parameters before checking for empty input', async () => {
    await assert.rejects(
      normalizeRecordedAudio(Buffer.alloc(0), 'Audio/WebM; codecs=opus', 1000),
      validationError('Recording is empty')
    )
  })
})
