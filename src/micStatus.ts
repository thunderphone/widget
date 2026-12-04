/**
 * Microphone status: what we know about whether the visitor's mic reaches us.
 *
 * - `unknown`   no mic attempt yet (before the first call, or right after connect()).
 * - `ok`        the browser gave us a working mic and it is picking up sound.
 * - `denied`    the visitor (or the browser/site policy) blocked mic access.
 * - `no_device` there is no microphone, or none that meets the request.
 * - `failed`    a mic exists but could not be opened or published (busy,
 *               unreadable, hardware error, insecure page, publish failure).
 * - `prompt`    the call is live but the browser's permission prompt has gone
 *               unanswered for {@link SILENCE_WINDOW_MS}: no mic yet, no error.
 * - `silent`    the call is live and unmuted, the mic track is running, but it
 *               has carried (near-)digital silence for {@link SILENCE_WINDOW_MS}.
 */
export type MicStatus = 'unknown' | 'ok' | 'denied' | 'no_device' | 'failed' | 'prompt' | 'silent'

/** The statuses that mean we can't hear the visitor. */
export type MicIssueKind = 'denied' | 'no_device' | 'failed' | 'prompt' | 'silent'

/** Issues that come from an error (as opposed to what we observe on a live call). */
export type HardMicIssueKind = 'denied' | 'no_device' | 'failed'

export interface MicIssue {
  kind: MicIssueKind
  /** Short, visitor-facing explanation with how to fix it (English). */
  message: string
  /** The browser/LiveKit error name behind a hard failure, e.g. "NotAllowedError". */
  errorName?: string
}

export const MIC_ISSUE_MESSAGES: Record<MicIssueKind, string> = {
  denied: "We can't hear you: your browser is blocking the microphone. Allow it from the icon in the address bar, then try again.",
  no_device: "We can't hear you: no microphone found. Connect one, then try again.",
  failed: "We can't hear you: your microphone didn't start. Close other apps that might be using it, then try again.",
  prompt: 'Your browser is asking to use your microphone. Click Allow so we can hear you.',
  silent: "We can't hear you. Check that your microphone is on and not muted.",
}

export function isMicIssue(status: MicStatus): status is MicIssueKind {
  return status === 'denied' || status === 'no_device' || status === 'failed' || status === 'prompt' || status === 'silent'
}

/**
 * Map a getUserMedia / LiveKit publish error to a mic status.
 *
 * Names follow the Media Capture spec plus the legacy Chrome/Firefox aliases
 * that LiveKit's own MediaDeviceFailure.getFailure() also recognizes.
 */
export function micStatusFromError(err: unknown): HardMicIssueKind {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : ''
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'no_device'
    default:
      // NotReadableError / TrackStartError (device busy or OS-level failure),
      // AbortError, TypeError (no mediaDevices: insecure page), publish errors.
      return 'failed'
  }
}

export function micIssueFromError(err: unknown): MicIssue {
  const kind = micStatusFromError(err)
  const errorName = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : undefined
  return { kind, message: MIC_ISSUE_MESSAGES[kind], ...(errorName ? { errorName } : {}) }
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
  /** The live mic track has been near-silent for the whole window. */
  silent: boolean
  /** Connected for the whole window with neither a mic nor an error. */
  promptPending: boolean
  connected: boolean
  muted: boolean
}): MicStatus {
  const { base, silent, promptPending, connected, muted } = opts
  if (base === 'denied' || base === 'no_device' || base === 'failed') return base
  if (!connected) return base
  if (base === 'unknown') return promptPending ? 'prompt' : 'unknown'
  if (silent && !muted) return 'silent'
  return 'ok'
}

// --- Silence detection -------------------------------------------------------

/**
 * How long the mic must stay near-silent before we say we can't hear the
 * visitor. Long enough that a visitor listening to the agent's greeting isn't
 * flagged on a pause, short enough to catch a dead mic during the greeting.
 */
export const SILENCE_WINDOW_MS = 5000

/**
 * Loudest sample allowed in the whole window, in dBFS. A live mic in a quiet
 * room (self-noise, breathing, echo-cancellation residue of the agent's voice)
 * peaks well above -60 dBFS within seconds even with noise suppression on; a
 * muted, disconnected or wrong input device delivers exact zeros or noise far
 * below it. Compared against the PEAK, not the average, so ordinary room noise
 * never counts as silence.
 */
export const SILENCE_THRESHOLD_DBFS = -60

/**
 * A gap between samples longer than this (background tab throttling, a
 * suspended AudioContext) restarts the window instead of counting as silence.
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
  maxGapMs?: number
}

/**
 * Feed it the peak amplitude of each chunk of mic audio with a timestamp;
 * it reports `silent` once every chunk for `windowMs` stayed under the
 * threshold, and clears on the first chunk above it.
 */
export class SilenceDetector {
  readonly windowMs: number
  readonly threshold: number
  readonly maxGapMs: number
  private windowStart: number | null = null
  private lastAt: number | null = null
  private _silent = false

  constructor(opts: SilenceDetectorOptions = {}) {
    this.windowMs = opts.windowMs ?? SILENCE_WINDOW_MS
    this.threshold = dbfsToLinear(opts.thresholdDbfs ?? SILENCE_THRESHOLD_DBFS)
    this.maxGapMs = opts.maxGapMs ?? SILENCE_MAX_GAP_MS
  }

  get silent(): boolean {
    return this._silent
  }

  /** Forget the current window (mute, new track, retry). Clears `silent`. */
  reset(): void {
    this.windowStart = null
    this.lastAt = null
    this._silent = false
  }

  /** Record one chunk. Returns the (possibly updated) `silent` flag. */
  push(peak: number, now: number): boolean {
    if (this.lastAt !== null && now - this.lastAt > this.maxGapMs) {
      // We weren't watching for a while: start a fresh window, but keep an
      // existing `silent` verdict until sound actually arrives.
      this.windowStart = null
    }
    this.lastAt = now

    if (!(peak <= this.threshold)) {
      // Sound (or a NaN we can't judge): not silent.
      this.windowStart = null
      this._silent = false
      return false
    }
    if (this.windowStart === null) this.windowStart = now
    if (now - this.windowStart >= this.windowMs) this._silent = true
    return this._silent
  }
}
