import { describe, it, expect, vi } from 'vitest'
import {
  MIC_DENIED_BY_SYSTEM_MESSAGE,
  MIC_ISSUE_MESSAGES,
  REMOTE_HOLD_MS,
  SILENCE_MAX_GAP_MS,
  SILENCE_WINDOW_MS,
  SilenceDetector,
  dbfsToLinear,
  effectiveMicStatus,
  guardToCall,
  isMicIssue,
  micIssueFromError,
  micIssueMessage,
  micIssueRetryable,
  micReasonFromError,
  micStatusFromError,
  peakAmplitude,
} from './micStatus'

const domError = (name: string, message = name) => Object.assign(new Error(message), { name })

describe('micStatusFromError', () => {
  it.each([
    ['NotAllowedError', 'denied'],
    ['PermissionDeniedError', 'denied'],
    ['SecurityError', 'denied'],
    ['NotFoundError', 'no_device'],
    ['DevicesNotFoundError', 'no_device'],
    ['OverconstrainedError', 'no_device'],
    ['ConstraintNotSatisfiedError', 'no_device'],
    ['TypeError', 'unsupported'],
    ['DeviceUnsupportedError', 'unsupported'],
    ['NotReadableError', 'failed'],
    ['TrackStartError', 'failed'],
    ['AbortError', 'failed'],
    ['PublishTrackError', 'failed'],
  ])('maps %s to %s', (name, expected) => {
    expect(micStatusFromError(domError(name))).toBe(expected)
  })

  it('maps a missing mediaDevices (TypeError) to unsupported', () => {
    expect(micStatusFromError(new TypeError('navigator.mediaDevices is unavailable'))).toBe('unsupported')
  })

  it('treats errors without a name as failed', () => {
    expect(micStatusFromError(undefined)).toBe('failed')
    expect(micStatusFromError('boom')).toBe('failed')
    expect(micStatusFromError({})).toBe('failed')
  })
})

describe('micReasonFromError / micIssueFromError', () => {
  it("spots Chrome's OS-level block", () => {
    const err = domError('NotAllowedError', 'Permission denied by system')
    expect(micReasonFromError(err)).toBe('system')
    expect(micIssueFromError(err)).toEqual({
      kind: 'denied',
      message: MIC_DENIED_BY_SYSTEM_MESSAGE,
      errorName: 'NotAllowedError',
      reason: 'system',
    })
    expect(MIC_DENIED_BY_SYSTEM_MESSAGE).toMatch(/Privacy & Security > Microphone/)
  })

  it('a browser-level denial points at the address bar', () => {
    const err = domError('NotAllowedError', 'Permission denied')
    expect(micReasonFromError(err)).toBeUndefined()
    expect(micIssueFromError(err)).toEqual({ kind: 'denied', message: MIC_ISSUE_MESSAGES.denied, errorName: 'NotAllowedError' })
    expect(MIC_ISSUE_MESSAGES.denied).toMatch(/address bar/)
  })

  it('only gives a reason for denials', () => {
    expect(micReasonFromError(domError('NotReadableError', 'Could not start audio source: system'))).toBeUndefined()
  })

  it('builds an issue without an error name when there is none', () => {
    expect(micIssueFromError(undefined)).toEqual({ kind: 'failed', message: MIC_ISSUE_MESSAGES.failed })
  })

  it('picks the message by kind and reason', () => {
    expect(micIssueMessage('denied', 'system')).toBe(MIC_DENIED_BY_SYSTEM_MESSAGE)
    expect(micIssueMessage('silent', 'system')).toBe(MIC_ISSUE_MESSAGES.silent)
    expect(micIssueMessage('unsupported')).not.toMatch(/other apps/)
  })
})

describe('isMicIssue / micIssueRetryable', () => {
  it('is true only for problems', () => {
    expect(isMicIssue('unknown')).toBe(false)
    expect(isMicIssue('ok')).toBe(false)
    for (const kind of ['denied', 'no_device', 'unsupported', 'failed', 'prompt', 'silent'] as const) {
      expect(isMicIssue(kind)).toBe(true)
      expect(MIC_ISSUE_MESSAGES[kind]).toBeTruthy()
    }
  })

  it('offers no retry where retrying cannot help', () => {
    expect(micIssueRetryable('prompt')).toBe(false)
    expect(micIssueRetryable('unsupported')).toBe(false)
    expect(micIssueRetryable('denied')).toBe(true)
    expect(micIssueRetryable('silent')).toBe(true)
  })
})

describe('effectiveMicStatus', () => {
  const live = { silent: false, promptPending: false, connected: true, muted: false }

  it('shows hard failures whatever the call state', () => {
    expect(effectiveMicStatus({ ...live, base: 'denied', silent: true })).toBe('denied')
    expect(effectiveMicStatus({ ...live, base: 'no_device', connected: false })).toBe('no_device')
    expect(effectiveMicStatus({ ...live, base: 'unsupported', connected: false })).toBe('unsupported')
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
  const deadInput = dbfsToLinear(-100) // a muted / unplugged input: dither at most
  const quietListener = dbfsToLinear(-80) // a working mic, heavily noise-suppressed, in a quiet room
  const agentTalking = dbfsToLinear(-20)

  /** Feed one mic/agent pair every STEP ms from `from` to `to` (inclusive); returns the last verdict. */
  const feed = (d: SilenceDetector, mic: number, from: number, to: number, agent = 0) => {
    let silent = false
    for (let t = from; t <= to; t += STEP) silent = d.push(mic, t, agent)
    return silent
  }

  it('flags digital silence only after the full window', () => {
    expect(SILENCE_WINDOW_MS).toBe(10000)
    const d = new SilenceDetector()
    expect(feed(d, 0, 0, SILENCE_WINDOW_MS - STEP)).toBe(false)
    expect(d.push(0, SILENCE_WINDOW_MS)).toBe(true)
    expect(d.silent).toBe(true)
  })

  it('flags a near-zero input below -90 dBFS', () => {
    const d = new SilenceDetector()
    expect(feed(d, deadInput, 0, SILENCE_WINDOW_MS)).toBe(true)
  })

  it('never flags a quiet listener on a working, noise-suppressed mic', () => {
    const d = new SilenceDetector()
    expect(feed(d, quietListener, 0, SILENCE_WINDOW_MS * 6)).toBe(false)
  })

  it('does not count time while the agent is speaking', () => {
    const d = new SilenceDetector()
    // 30 s of the agent talking over a dead-quiet mic: no time accrues
    expect(feed(d, 0, 0, 30000, agentTalking)).toBe(false)
    // the agent's last loud chunk was at 30 s: the hold passes, then the full window has to elapse
    const flagAt = 30000 + REMOTE_HOLD_MS + SILENCE_WINDOW_MS
    expect(feed(d, 0, 30000 + STEP, flagAt - STEP)).toBe(false)
    expect(d.push(0, flagAt)).toBe(true)
  })

  it('keeps time already accrued across the agent speaking', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, 6000) // 6 s accrued
    feed(d, 0, 6200, 20000, agentTalking) // paused
    // only ~4 s more of a quiet agent are needed (after the hold)
    const resume = 20200 + REMOTE_HOLD_MS
    expect(feed(d, 0, 20200, resume + 3000)).toBe(false)
    expect(feed(d, 0, resume + 3200, resume + 4400)).toBe(true)
  })

  it('a single mic peak above the threshold starts over', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, 9000)
    expect(d.push(quietListener, 9200)).toBe(false)
    // a fresh 10 s from the peak
    expect(feed(d, 0, 9400, 9200 + SILENCE_WINDOW_MS - STEP)).toBe(false)
    expect(d.push(0, 9200 + SILENCE_WINDOW_MS)).toBe(true)
  })

  it('clears as soon as sound arrives', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, SILENCE_WINDOW_MS)
    expect(d.silent).toBe(true)
    expect(d.push(quietListener, SILENCE_WINDOW_MS + STEP)).toBe(false)
    expect(d.silent).toBe(false)
  })

  it('does not count a gap in sampling (background tab) toward the window', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, 1000)
    // nothing for 30 s, then quiet again: the gap adds nothing
    const resume = 1000 + SILENCE_MAX_GAP_MS + 30000
    expect(feed(d, 0, resume, resume + SILENCE_WINDOW_MS - 1000 - STEP)).toBe(false)
    expect(feed(d, 0, resume + SILENCE_WINDOW_MS - 1000, resume + SILENCE_WINDOW_MS)).toBe(true)
  })

  it('keeps an existing silent verdict across a gap until sound arrives', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, SILENCE_WINDOW_MS)
    expect(d.push(0, SILENCE_WINDOW_MS + 30000)).toBe(true)
  })

  it('reset clears the verdict and the accrued time', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, SILENCE_WINDOW_MS)
    d.reset()
    expect(d.silent).toBe(false)
    expect(feed(d, 0, 20000, 20000 + SILENCE_WINDOW_MS - STEP)).toBe(false)
  })

  it('treats an unreadable (NaN) chunk as sound, not silence', () => {
    const d = new SilenceDetector()
    feed(d, 0, 0, SILENCE_WINDOW_MS - STEP)
    expect(d.push(NaN, SILENCE_WINDOW_MS)).toBe(false)
  })

  it('honours custom thresholds', () => {
    const d = new SilenceDetector({ windowMs: 1000, thresholdDbfs: -40 })
    expect(feed(d, dbfsToLinear(-50), 0, 1000)).toBe(true)
  })
})

describe('guardToCall', () => {
  it('passes calls through while the call is current', () => {
    let current: object | null = { id: 1 }
    const call = current
    const onMicError = vi.fn()
    const guarded = guardToCall(call, () => current, { onMicError })
    guarded.onMicError?.(new Error('x'))
    expect(onMicError).toHaveBeenCalledTimes(1)
    current = null
  })

  it('drops late results from a call that ended or was replaced', () => {
    const first = { id: 1 }
    let current: object | null = first
    const onMicError = vi.fn()
    const onMicSilence = vi.fn()
    const guarded = guardToCall(first, () => current, { onMicError, onMicSilence })
    current = null // hung up: a deferred 408 arrives now
    guarded.onMicError?.(domError('PublishTrackError'))
    current = { id: 2 } // next call
    guarded.onMicError?.(domError('PublishTrackError'))
    guarded.onMicSilence?.(true)
    expect(onMicError).not.toHaveBeenCalled()
    expect(onMicSilence).not.toHaveBeenCalled()
  })

  it('never fires for a missing call and keeps absent callbacks absent', () => {
    const onMicError = vi.fn()
    const guarded = guardToCall(null, () => null, { onMicError, onMicPublished: undefined })
    guarded.onMicError?.(new Error('x'))
    expect(onMicError).not.toHaveBeenCalled()
    expect(guarded.onMicPublished).toBeUndefined()
  })
})
