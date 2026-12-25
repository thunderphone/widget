/**
 * Microphone status: what we know about whether the visitor's mic reaches us.
 *
 * - `unknown`     no mic attempt yet (before the first call, or right after connect()).
 * - `ok`          the browser gave us a working mic.
 * - `denied`      the visitor, the browser or the operating system blocked mic access.
 * - `no_device`   there is no microphone, or none that meets the request.
 * - `unsupported` this browser/page can't capture audio at all (no
 *                 `navigator.mediaDevices`, e.g. an insecure http page; or
 *                 LiveKit's DeviceUnsupportedError).
 * - `failed`      a mic exists but could not be opened or published (busy,
 *                 unreadable, hardware error, publish failure).
 * - `prompt`      the call is live but the browser's permission prompt has gone
 *                 unanswered for {@link PROMPT_WINDOW_MS}: no mic yet, no error.
 * - `silent`      the call is live and unmuted, the mic track is running, but it
 *                 has carried near-digital silence for {@link SILENCE_WINDOW_MS}
 *                 of time in which the agent wasn't speaking.
 */
export type MicStatus =
  | 'unknown' | 'ok' | 'denied' | 'no_device' | 'unsupported' | 'failed' | 'prompt' | 'silent'

/** The statuses that mean we can't hear the visitor. */
export type MicIssueKind = 'denied' | 'no_device' | 'unsupported' | 'failed' | 'prompt' | 'silent'

/** Issues that come from an error (as opposed to what we observe on a live call). */
export type HardMicIssueKind = 'denied' | 'no_device' | 'unsupported' | 'failed'

/**
 * Finer cause within a kind, where the fix differs:
 * `system`: the operating system (not the browser) blocks the mic for this
 * browser, e.g. Chrome's "Permission denied by system" on macOS.
 */
export type MicIssueReason = 'system'

export interface MicIssue {
  kind: MicIssueKind
  /** Short, visitor-facing explanation with how to fix it (English). */
  message: string
  /** The browser/LiveKit error name behind a hard failure, e.g. "NotAllowedError". */
  errorName?: string
  reason?: MicIssueReason
}

export const MIC_ISSUE_MESSAGES: Record<MicIssueKind, string> = {
  denied: "We can't hear you: your browser is blocking the microphone. Allow it from the icon in the address bar, then try again.",
  no_device: "We can't hear you: no microphone found. Connect one, then try again.",
  unsupported: "We can't hear you: this browser can't use a microphone on this page. Try a different browser.",
  failed: "We can't hear you: your microphone didn't start. Close other apps that might be using it, then try again.",
  prompt: 'Your browser is asking to use your microphone. Click Allow so we can hear you.',
  silent: "We can't hear you. Check that your microphone is on and not muted.",
}

/** `denied` with reason `system`: the fix is in the OS privacy settings, not the address bar. */
export const MIC_DENIED_BY_SYSTEM_MESSAGE =
  "We can't hear you: your computer is blocking this browser from using the microphone. " +
  'Allow it in your privacy settings (on a Mac: System Settings > Privacy & Security > Microphone), then try again.'

/** Kinds where pressing retry can't help (the fix is outside the page). */
export function micIssueRetryable(kind: MicIssueKind): boolean {
  return kind !== 'prompt' && kind !== 'unsupported'
}

export function micIssueMessage(kind: MicIssueKind, reason?: MicIssueReason): string {
  return kind === 'denied' && reason === 'system' ? MIC_DENIED_BY_SYSTEM_MESSAGE : MIC_ISSUE_MESSAGES[kind]
}

export function isMicIssue(status: MicStatus): status is MicIssueKind {
  return status !== 'unknown' && status !== 'ok'
}

function errorName(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : undefined
}

/**
 * Map a getUserMedia / LiveKit publish error to a mic status.
 *
 * Names follow the Media Capture spec plus the legacy Chrome/Firefox aliases
 * that LiveKit's own MediaDeviceFailure.getFailure() also recognizes.
 */
export function micStatusFromError(err: unknown): HardMicIssueKind {
  switch (errorName(err)) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'no_device'
    case 'TypeError': // no navigator.mediaDevices (insecure page, old browser)
    case 'DeviceUnsupportedError': // LiveKit
      return 'unsupported'
    default:
      // NotReadableError / TrackStartError (device busy or OS-level failure),
      // AbortError, LiveKit publish errors.
      return 'failed'
  }
}

/** `failed` because the mic couldn't be sent to the call, not because the browser couldn't open it. */
export function isPublishError(err: unknown): boolean {
  return micStatusFromError(err) === 'failed'
    && !['NotReadableError', 'TrackStartError', 'AbortError'].includes(errorName(err) ?? '')
}

/** The finer cause of an error, where the advice differs. */
export function micReasonFromError(err: unknown): MicIssueReason | undefined {
  if (micStatusFromError(err) !== 'denied') return undefined
  const message = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : ''
  // Chrome: "Permission denied by system" when macOS/Windows privacy settings block the browser.
  return /system/i.test(message) ? 'system' : undefined
}

export function micIssueFromError(err: unknown): MicIssue {
  const kind = micStatusFromError(err)
  const reason = micReasonFromError(err)
  const name = errorName(err)
  return {
    kind,
    message: micIssueMessage(kind, reason),
    ...(name ? { errorName: name } : {}),
    ...(reason ? { reason } : {}),
  }
}

/** The mic state a hook tracks directly: no attempt yet, working, or a hard failure. */
export type MicBaseStatus = 'unknown' | 'ok' | HardMicIssueKind

/**
 * Combine the hard mic state with live-call observations into what to show.
 * A hard failure always wins. `prompt` and `silent` only count while the call
 * is connected; `silent` also needs the visitor not to have muted themselves.
 */
export function effectiveMicStatus(opts: {
  base: MicBaseStatus
  /** The live mic track has carried near-digital silence for the whole window. */
  silent: boolean
  /** Connected for the whole prompt window with neither a mic nor an error. */
  promptPending: boolean
  connected: boolean
  muted: boolean
}): MicStatus {
  const { base, silent, promptPending, connected, muted } = opts
  if (base !== 'unknown' && base !== 'ok') return base
  if (!connected) return base
  if (base === 'unknown') return promptPending ? 'prompt' : 'unknown'
  if (silent && !muted) return 'silent'
  return 'ok'
}

// --- Silence detection -------------------------------------------------------
//
// `silent` means a dead input, not a quiet visitor. LiveKit captures with
// noise suppression, auto gain and voice isolation on, and the probe reads
// that processed track: a working mic in a quiet room can sit very low, more
// so while echo cancellation damps the agent's voice, and OS voice processing
// (macOS) can bring it close to zero. So we only flag what a working mic can't
// produce for long: (near-)digital silence, timed only while the agent is
// quiet, over a long window.

/** Time with a near-silent mic AND a quiet agent before we flag `silent`. */
export const SILENCE_WINDOW_MS = 10000

/**
 * How long a live call may wait on the browser's permission prompt (no mic,
 * no error) before we tell the visitor to answer it.
 */
export const PROMPT_WINDOW_MS = 5000

/**
 * Loudest mic sample allowed, in dBFS: at -90 only exact zeros, dither and
 * the last bit of a 16-bit converter pass, i.e. a muted, disconnected or
 * wrong input. Compared against the PEAK, so any real signal clears it.
 */
export const SILENCE_THRESHOLD_DBFS = -90

/**
 * The agent counts as speaking while its audio peaks above this; that time
 * doesn't count toward the window (echo cancellation can legitimately press
 * the visitor's mic toward zero while the agent talks).
 */
export const REMOTE_SPEAKING_DBFS = -50

/** Keep treating the agent as speaking this long after its last loud chunk (gaps between words). */
export const REMOTE_HOLD_MS = 1000

/**
 * A gap between samples longer than this (background tab throttling, a
 * suspended AudioContext) isn't counted toward the window.
 */
export const SILENCE_MAX_GAP_MS = 1000

export function dbfsToLinear(dbfs: number): number {
  return Math.pow(10, dbfs / 20)
}

/** Largest absolute sample in a buffer of float PCM samples (-1..1). */
export function peakAmplitude(samples: ArrayLike<number>): number {
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i])
    if (v > peak) peak = v
  }
  return peak
}

export interface SilenceDetectorOptions {
  windowMs?: number
  thresholdDbfs?: number
  remoteSpeakingDbfs?: number
  remoteHoldMs?: number
  maxGapMs?: number
}

/**
 * Feed it, for each chunk, the peak of the visitor's mic and of the agent's
 * audio with a timestamp. It accrues the time between chunks only while the
 * mic is under the silence threshold and the agent hasn't spoken within
 * `remoteHoldMs`; once that reaches `windowMs` it reports `silent`. The first
 * mic chunk above the threshold clears it and starts over.
 */
export class SilenceDetector {
  readonly windowMs: number
  readonly threshold: number
  readonly remoteThreshold: number
  readonly remoteHoldMs: number
  readonly maxGapMs: number
  private accruedMs = 0
  private lastAt: number | null = null
  private remoteLoudAt: number | null = null
  private _silent = false

  constructor(opts: SilenceDetectorOptions = {}) {
    this.windowMs = opts.windowMs ?? SILENCE_WINDOW_MS
    this.threshold = dbfsToLinear(opts.thresholdDbfs ?? SILENCE_THRESHOLD_DBFS)
    this.remoteThreshold = dbfsToLinear(opts.remoteSpeakingDbfs ?? REMOTE_SPEAKING_DBFS)
    this.remoteHoldMs = opts.remoteHoldMs ?? REMOTE_HOLD_MS
    this.maxGapMs = opts.maxGapMs ?? SILENCE_MAX_GAP_MS
  }

  get silent(): boolean {
    return this._silent
  }

  /** Forget everything (mute, new track, retry). Clears `silent`. */
  reset(): void {
    this.accruedMs = 0
    this.lastAt = null
    this.remoteLoudAt = null
    this._silent = false
  }

  /**
   * Record one chunk: `peak` is the mic's peak amplitude (0..1), `remotePeak`
   * the agent's. Returns the (possibly updated) `silent` flag.
   */
  push(peak: number, now: number, remotePeak = 0): boolean {
    const dt = this.lastAt === null ? 0 : now - this.lastAt
    this.lastAt = now

    if (!(peak <= this.threshold)) {
      // Sound (or a NaN we can't judge): not silent.
      this.accruedMs = 0
      this._silent = false
      return false
    }

    if (remotePeak > this.remoteThreshold) this.remoteLoudAt = now
    const agentSpeaking = this.remoteLoudAt !== null && now - this.remoteLoudAt <= this.remoteHoldMs
    // A long gap (we weren't watching) or the agent talking: don't count it,
    // but keep what was accrued and any existing verdict.
    if (!agentSpeaking && dt > 0 && dt <= this.maxGapMs) this.accruedMs += dt
    if (this.accruedMs >= this.windowMs) this._silent = true
    return this._silent
  }
}

// --- Call guard ---------------------------------------------------------------

/**
 * Wrap callbacks so they only act while `token` is still the current call:
 * LiveKit can reject a deferred publish (e.g. a 408 about 15 s later, when the
 * visitor answers the prompt after hanging up) long after its call is over.
 */
export function guardToCall<T extends Record<string, ((...args: never[]) => void) | undefined>>(
  token: unknown,
  current: () => unknown,
  callbacks: T,
): T {
  const guarded = {} as Record<string, unknown>
  for (const [key, fn] of Object.entries(callbacks)) {
    guarded[key] = fn
      ? (...args: never[]) => {
          if (token !== null && token !== undefined && current() === token) fn(...args)
        }
      : undefined
  }
  return guarded as T
}
