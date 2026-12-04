import { describe, it, expect } from 'vitest'
import {
  MIC_ISSUE_MESSAGES,
  SILENCE_MAX_GAP_MS,
  SILENCE_WINDOW_MS,
  SilenceDetector,
  dbfsToLinear,
  effectiveMicStatus,
  isMicIssue,
  micIssueFromError,
  micStatusFromError,
  peakAmplitude,
} from './micStatus'

const domError = (name: string) => Object.assign(new Error(name), { name })

describe('micStatusFromError', () => {
  it.each([
    ['NotAllowedError', 'denied'],
    ['PermissionDeniedError', 'denied'],
    ['SecurityError', 'denied'],
    ['NotFoundError', 'no_device'],
    ['DevicesNotFoundError', 'no_device'],
    ['OverconstrainedError', 'no_device'],
    ['ConstraintNotSatisfiedError', 'no_device'],
    ['NotReadableError', 'failed'],
    ['TrackStartError', 'failed'],
    ['AbortError', 'failed'],
    ['TypeError', 'failed'],
    ['PublishTrackError', 'failed'],
  ])('maps %s to %s', (name, expected) => {
    expect(micStatusFromError(domError(name))).toBe(expected)
  })

  it('treats errors without a name as failed', () => {
    expect(micStatusFromError(undefined)).toBe('failed')
    expect(micStatusFromError('boom')).toBe('failed')
    expect(micStatusFromError({})).toBe('failed')
  })

  it('builds an issue with the message and error name', () => {
    expect(micIssueFromError(domError('NotAllowedError'))).toEqual({
      kind: 'denied',
      message: MIC_ISSUE_MESSAGES.denied,
      errorName: 'NotAllowedError',
    })
    expect(micIssueFromError(undefined)).toEqual({ kind: 'failed', message: MIC_ISSUE_MESSAGES.failed })
  })
})

describe('isMicIssue', () => {
  it('is true only for problems', () => {
    expect(isMicIssue('unknown')).toBe(false)
    expect(isMicIssue('ok')).toBe(false)
    for (const kind of ['denied', 'no_device', 'failed', 'prompt', 'silent'] as const) {
      expect(isMicIssue(kind)).toBe(true)
      expect(MIC_ISSUE_MESSAGES[kind]).toBeTruthy()
    }
  })
})

describe('effectiveMicStatus', () => {
  const live = { silent: false, promptPending: false, connected: true, muted: false }

  it('shows hard failures whatever the call state', () => {
    expect(effectiveMicStatus({ ...live, base: 'denied', silent: true })).toBe('denied')
    expect(effectiveMicStatus({ ...live, base: 'no_device', connected: false })).toBe('no_device')
    expect(effectiveMicStatus({ ...live, base: 'failed', muted: true })).toBe('failed')
  })

  it('shows silent only while connected and unmuted', () => {
    expect(effectiveMicStatus({ ...live, base: 'ok', silent: true })).toBe('silent')
    expect(effectiveMicStatus({ ...live, base: 'ok', silent: true, muted: true })).toBe('ok')
    expect(effectiveMicStatus({ ...live, base: 'ok', silent: true, connected: false })).toBe('ok')
    expect(effectiveMicStatus({ ...live, base: 'ok' })).toBe('ok')
  })

  it('shows prompt only while connected with no mic answer yet', () => {
    expect(effectiveMicStatus({ ...live, base: 'unknown', promptPending: true })).toBe('prompt')
    expect(effectiveMicStatus({ ...live, base: 'unknown' })).toBe('unknown')
    expect(effectiveMicStatus({ ...live, base: 'unknown', promptPending: true, connected: false })).toBe('unknown')
    expect(effectiveMicStatus({ ...live, base: 'ok', promptPending: true })).toBe('ok')
  })
})

describe('peakAmplitude / dbfsToLinear', () => {
  it('returns the largest absolute sample', () => {
    expect(peakAmplitude([0, 0.1, -0.5, 0.2])).toBe(0.5)
    expect(peakAmplitude(new Float32Array(8))).toBe(0)
  })

  it('converts dBFS to linear amplitude', () => {
    expect(dbfsToLinear(0)).toBe(1)
    expect(dbfsToLinear(-60)).toBeCloseTo(0.001, 6)
  })
})

describe('SilenceDetector', () => {
  const STEP = 200
  const quiet = dbfsToLinear(-75) // a dead / muted input: far below the threshold
  const roomNoise = dbfsToLinear(-50) // a live mic in a quiet room peaks around here

  /** Feed `value` every STEP ms from `from` to `to` (inclusive); returns the last verdict. */
  const feed = (d: SilenceDetector, value: number, from: number, to: number) => {
    let silent = false
    for (let t = from; t <= to; t += STEP) silent = d.push(value, t)
    return silent
  }

  it('flags digital silence only after the full window', () => {
    const d = new SilenceDetector()
    expect(feed(d, 0, 0, SILENCE_WINDOW_MS - STEP)).toBe(false)
    expect(d.push(0, SILENCE_WINDOW_MS)).toBe(true)
    expect(d.silent).toBe(true)
  })

  it('flags near-zero signal below -60 dBFS', () => {
    const d = new SilenceDetector()
    expect(feed(d, quiet, 0, SILENCE_WINDOW_MS)).toBe(true)
  })

  it('never flags ordinary room noise', () => {
    const d = new SilenceDetector()
    expect(feed(d, roomNoise, 0, SILENCE_WINDOW_MS * 4)).toBe(false)
  })

  it('a single peak above the threshold restarts the window', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, 4000)
    expect(d.push(roomNoise, 4200)).toBe(false)
    // needs another full window from the next quiet chunk
    expect(feed(d, 0, 4400, 4400 + SILENCE_WINDOW_MS - STEP)).toBe(false)
    expect(d.push(0, 4400 + SILENCE_WINDOW_MS)).toBe(true)
  })

  it('clears as soon as sound arrives', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, SILENCE_WINDOW_MS)
    expect(d.silent).toBe(true)
    expect(d.push(roomNoise, SILENCE_WINDOW_MS + STEP)).toBe(false)
    expect(d.silent).toBe(false)
  })

  it('does not count a gap in sampling (background tab) toward the window', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, 1000)
    // nothing for 10 s, then quiet again: the window restarts at the gap
    const resume = 1000 + SILENCE_MAX_GAP_MS + 10000
    expect(feed(d, 0, resume, resume + SILENCE_WINDOW_MS - STEP)).toBe(false)
    expect(d.push(0, resume + SILENCE_WINDOW_MS)).toBe(true)
  })

  it('keeps an existing silent verdict across a gap until sound arrives', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, SILENCE_WINDOW_MS)
    expect(d.push(0, SILENCE_WINDOW_MS + 30000)).toBe(true)
  })

  it('reset clears the verdict and the window', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, SILENCE_WINDOW_MS)
    d.reset()
    expect(d.silent).toBe(false)
    expect(feed(d, 0, 6000, 6000 + SILENCE_WINDOW_MS - STEP)).toBe(false)
  })

  it('treats an unreadable (NaN) chunk as sound, not silence', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, SILENCE_WINDOW_MS - STEP)
    expect(d.push(NaN, SILENCE_WINDOW_MS)).toBe(false)
  })

  it('honours custom thresholds', () => {
    const d = new SilenceDetector({ windowMs: 1000, thresholdDbfs: -40 })
    expect(feed(d, roomNoise, 0, 1000)).toBe(true) // -50 dBFS is under -40
  })
})
