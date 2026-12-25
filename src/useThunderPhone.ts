import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, createElement } from 'react'
import { LiveKitRoom } from '@livekit/components-react'
import { AudioHandler } from './AudioHandler'
import { createWidgetSession, WidgetAPIError } from './api'
import { CONNECTION_FAILED, CONNECTION_FAILED_MESSAGE, CONNECT_TIMEOUT_MS, type ConnectionFailure } from './connection'
import {
  PROMPT_WINDOW_MS,
  effectiveMicStatus,
  guardToCall,
  isMicIssue,
  micIssueMessage,
  micReasonFromError,
  isPublishError,
  micStatusFromError,
  type MicBaseStatus,
  type MicIssue,
  type MicIssueReason,
  type MicStatus,
} from './micStatus'
import type { WidgetAnalyticsContext, WidgetState, WidgetSessionResponse } from './types'

const DEFAULT_RINGTONE_URL = 'https://cdn.thunderphone.com/widget/assets/ringtone-default.mp3'

export interface UseThunderPhoneOptions {
  publishableKey: string
  apiBase?: string
  /** Optional per-session language code or locale, e.g. "en", "es", or "fr-FR". */
  language?: string
  /** Optional per-session voice name, e.g. "maria". */
  voice?: string
  /** Optional per-session factual website/page context. */
  context?: string
  /**
   * Called when a call starts; return the visitor's current analytics
   * identifiers so the platform can join the call to the visitor's
   * analytics session. A function (not static values) because replay URLs
   * and distinct ids typically arrive after mount.
   */
  analytics?: () => WidgetAnalyticsContext | undefined
  onConnect?: () => void
  onDisconnect?: () => void
  onError?: (error: { error: string; message: string }) => void
  /**
   * Called when a call was set up but its voice connection never came up
   * (followed by `onDisconnect`). Separate from `onError`, which it doesn't call.
   */
  onConnectionFailed?: (failure: ConnectionFailure) => void
  /**
   * Called when we can't hear the visitor: mic blocked, missing, failing,
   * permission prompt left unanswered, or a live mic carrying silence. Fires
   * once per kind per call attempt (connect()), so it can be counted.
   */
  onMicIssue?: (issue: MicIssue) => void
  /**
   * Play a ringtone while connecting. Opt-in — disabled by default.
   * - `true` plays the default ringtone from the ThunderPhone CDN.
   * - A string URL plays a custom audio file.
   * - `false` or omitted disables the ringtone.
   */
  ringtone?: boolean | string
}

export interface UseThunderPhoneReturn {
  state: WidgetState
  connect: () => void
  disconnect: () => void
  toggleMute: () => void
  isMuted: boolean
  error: string | undefined
  /** Code behind `error`: an API error code, `'unknown'`, or `'connection_failed'` when the voice connection never came up. */
  errorCode: string | undefined
  agentName: string | undefined
  /** 0–1 audio level (static snapshot, for convenience). */
  audioLevel: number
  /** Mutable ref with real-time 0–1 audio level. Read from rAF loops for smooth animation. */
  audioLevelRef: React.RefObject<number>
  /** Render this somewhere in your tree — it's invisible but handles audio. */
  audio: ReactNode
  /**
   * Whether the visitor's microphone reaches us. `'unknown'` until the first
   * mic attempt; `'ok'` when it works; anything else is a problem to show
   * (see `micMessage`). `'prompt'` and `'silent'` only occur while connected.
   */
  micStatus: MicStatus
  /** Short, visitor-facing explanation for a mic problem (English); undefined when there is none. */
  micMessage: string | undefined
  /**
   * The current mic problem in full (kind, message, error name, and `reason`
   * where the fix differs, e.g. `'system'` for an OS-level block); undefined
   * when there is none.
   */
  micIssue: MicIssue | undefined
  /**
   * Ask for the mic again: re-requests permission outside a call, or
   * restarts (and unmutes) the mic during one. The call keeps going.
   */
  retryMic: () => void
}

/** Resolve the ringtone option to a URL or null. */
function resolveRingtoneUrl(ringtone: boolean | string | undefined): string | null {
  if (ringtone === true || ringtone === 'default') return DEFAULT_RINGTONE_URL
  if (typeof ringtone === 'string' && ringtone.length > 0) return ringtone
  return null
}

/** Fade out an audio element over ~200ms, then pause and reset it. */
function fadeOutAndStop(audio: HTMLAudioElement) {
  if (audio.paused) return
  const fadeInterval = setInterval(() => {
    const next = audio.volume - 0.1
    if (next <= 0) {
      clearInterval(fadeInterval)
      audio.pause()
      audio.currentTime = 0
      audio.volume = 1.0
    } else {
      audio.volume = next
    }
  }, 20) // 10 steps × 20ms = 200ms fade
  // Return the interval ID so callers can cancel if needed.
  return fadeInterval
}

export function useThunderPhone(opts: UseThunderPhoneOptions): UseThunderPhoneReturn {
  const [state, setState] = useState<WidgetState>('idle')
  const [session, setSession] = useState<WidgetSessionResponse | null>(null)
  const [muted, setMuted] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [errorCode, setErrorCode] = useState<string | undefined>()
  const audioLevelRef = useRef(0)
  const setAudioLevel = useCallback((v: number) => { audioLevelRef.current = v }, [])

  // --- Mic status ---
  const [micBase, setMicBase] = useState<MicBaseStatus>('unknown')
  const [micErrorName, setMicErrorName] = useState<string | undefined>()
  const [micReason, setMicReason] = useState<MicIssueReason | undefined>()
  // LiveKit gave up publishing the mic before the call connected. That is the
  // connection's fault until the call connects anyway, so it isn't shown before.
  const [micUnpublished, setMicUnpublished] = useState(false)
  const [micSilent, setMicSilent] = useState(false)
  const [micPromptPending, setMicPromptPending] = useState(false)
  const [micRetryNonce, setMicRetryNonce] = useState(0)
  const reportedMicIssuesRef = useRef(new Set<MicStatus>())
  const onMicIssueRef = useRef(opts.onMicIssue)
  onMicIssueRef.current = opts.onMicIssue
  // Read through refs: pages pass these inline, and a new identity on every
  // render must not re-run the live call's room listeners.
  const onConnectRef = useRef(opts.onConnect)
  onConnectRef.current = opts.onConnect
  const onDisconnectRef = useRef(opts.onDisconnect)
  onDisconnectRef.current = opts.onDisconnect
  const onErrorRef = useRef(opts.onError)
  onErrorRef.current = opts.onError
  const onConnectionFailedRef = useRef(opts.onConnectionFailed)
  onConnectionFailedRef.current = opts.onConnectionFailed

  const handleMicOk = useCallback(() => {
    setMicBase('ok')
    setMicErrorName(undefined)
    setMicReason(undefined)
    setMicUnpublished(false)
  }, [])
  const handleMicError = useCallback((err: unknown) => {
    setMicBase(micStatusFromError(err))
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : undefined
    setMicErrorName(name)
    setMicReason(micReasonFromError(err))
    setMicUnpublished(false)
  }, [])
  const resetMic = useCallback(() => {
    setMicBase('unknown')
    setMicErrorName(undefined)
    setMicReason(undefined)
    setMicUnpublished(false)
    setMicSilent(false)
  }, [])

  // Late results from an earlier call or attempt must not touch this one:
  // each connect() is an attempt, each session a call.
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const attemptRef = useRef(0)
  const sessionRef = useRef<WidgetSessionResponse | null>(null)
  /** Whether the agent has joined this attempt's call. */
  const agentConnectedRef = useRef(false)

  // --- Warm-mic management ---
  // The stream acquired at connect() is held (not stopped) until the call
  // leaves 'connecting'. Releasing it immediately would let the OS drop the
  // audio device out of communications mode, and LiveKit's own capture at
  // room connect would re-engage it — an audible output dropout mid-call-
  // setup (a long one on Bluetooth headsets, which switch profiles). Holding
  // the stream keeps the device mode engaged so LiveKit's capture is silent.
  const warmMicRef = useRef<MediaStream | null>(null)
  const stateRef = useRef<WidgetState>('idle')

  useEffect(() => {
    stateRef.current = state
  }, [state])

  const releaseWarmMic = useCallback(() => {
    const stream = warmMicRef.current
    if (!stream) return
    warmMicRef.current = null
    stream.getTracks().forEach((t) => t.stop())
  }, [])

  // Release once connected (LiveKit has its own capture by then), on
  // error/disconnect (never hold the mic outside a connection attempt),
  // and on unmount.
  useEffect(() => {
    if (state !== 'connecting') releaseWarmMic()
  }, [state, releaseWarmMic])

  useEffect(() => releaseWarmMic, [releaseWarmMic])

  // --- Ringtone management ---
  const ringtoneUrl = resolveRingtoneUrl(opts.ringtone)
  const ringtoneRef = useRef<HTMLAudioElement | null>(null)
  const fadeRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)

  // Preload the ringtone audio element once when configured.
  useEffect(() => {
    if (!ringtoneUrl) {
      ringtoneRef.current = null
      return
    }
    const audio = new Audio()
    audio.crossOrigin = 'anonymous'
    audio.loop = true
    audio.preload = 'auto'
    audio.volume = 1.0
    audio.src = ringtoneUrl
    ringtoneRef.current = audio
    return () => {
      audio.pause()
      audio.src = ''
      ringtoneRef.current = null
    }
  }, [ringtoneUrl])

  // Stop ringtone when leaving the 'connecting' state.
  // Starting the ringtone is done synchronously inside connect() so it
  // executes within the user-gesture call stack (required by browsers).
  useEffect(() => {
    if (state !== 'connecting') {
      const audio = ringtoneRef.current
      if (audio && !audio.paused) {
        // Cancel any previous fade that's still running.
        if (fadeRef.current) clearInterval(fadeRef.current)
        fadeRef.current = fadeOutAndStop(audio)
      }
    }

    return () => {
      if (fadeRef.current) {
        clearInterval(fadeRef.current)
        fadeRef.current = undefined
      }
    }
  }, [state])

  const handleDisconnect = useCallback(() => {
    sessionRef.current = null
    setState('disconnected')
    setSession(null)
    setMuted(false)
    setMicSilent(false)
    onDisconnectRef.current?.()
    // Only if nothing newer happened: the visitor may already be calling again.
    setTimeout(() => setState((s) => (s === 'disconnected' ? 'idle' : s)), 1500)
  }, [])

  // The voice connection never came up: say so instead of looking like a hang-up.
  const failConnection = useCallback(() => {
    attemptRef.current++ // a session still on its way must not start a call now
    sessionRef.current = null
    setState('error')
    setSession(null)
    setMuted(false)
    setMicSilent(false)
    setError(CONNECTION_FAILED_MESSAGE)
    setErrorCode(CONNECTION_FAILED)
    onConnectionFailedRef.current?.({ error: CONNECTION_FAILED, message: CONNECTION_FAILED_MESSAGE })
    // A dropped connection has always called this; pages reset their own call UI on it.
    onDisconnectRef.current?.()
  }, [])

  // The call couldn't be set up at all: the API refused, or never answered.
  const failSetup = useCallback((code: string, message: string) => {
    attemptRef.current++
    setState('error')
    setError(message)
    setErrorCode(code)
    onErrorRef.current?.({ error: code, message })
  }, [])

  useEffect(() => {
    if (state !== 'connecting') return
    const id = setTimeout(() => {
      // The agent may have joined just now, before this timer was cleared.
      if (agentConnectedRef.current) return
      if (sessionRef.current) failConnection()
      else failSetup('unknown', 'Unable to connect.')
    }, CONNECT_TIMEOUT_MS)
    return () => clearTimeout(id)
  }, [state, failConnection, failSetup])

  const handleRoomDisconnected = useCallback(() => {
    if (agentConnectedRef.current) handleDisconnect()
    else failConnection()
  }, [handleDisconnect, failConnection])

  const handleAgentConnected = useCallback(() => {
    agentConnectedRef.current = true
    setState('connected')
    onConnectRef.current?.()
  }, [])

  const connect = useCallback(async () => {
    if (state === 'connecting' || state === 'connected') return
    setState('connecting')
    setError(undefined)
    setErrorCode(undefined)
    agentConnectedRef.current = false
    resetMic()
    reportedMicIssuesRef.current = new Set()
    const attempt = ++attemptRef.current
    const isThisAttempt = () => mountedRef.current && attemptRef.current === attempt

    // Start ringtone immediately — this MUST happen synchronously within
    // the user-gesture (click) call stack or the browser will block it.
    const ringtoneAudio = ringtoneRef.current
    if (ringtoneAudio) {
      // Cancel any lingering fade from a previous attempt.
      if (fadeRef.current) {
        clearInterval(fadeRef.current)
        fadeRef.current = undefined
      }
      ringtoneAudio.currentTime = 0
      ringtoneAudio.volume = 1.0
      ringtoneAudio.play().catch(() => {})
    }

    // Warm up mic permission in the background so the browser prompt (if
    // needed) overlaps with the API call, and HOLD the stream until the call
    // leaves 'connecting' (see warm-mic management above) so the audio
    // device is already in communications mode when LiveKit captures.
    // A failure here is the earliest sign we won't hear the visitor
    // (blocked, no device, busy), so it sets micStatus right away; LiveKit's
    // own publish later confirms or corrects it.
    if (!navigator.mediaDevices?.getUserMedia) {
      // Insecure (http) page or a browser without mic support.
      handleMicError(new TypeError('navigator.mediaDevices is unavailable'))
    } else {
      navigator.mediaDevices.getUserMedia({ audio: true }).then(
        (stream) => {
          // The attempt may already be over (fast error path, user hung up,
          // a newer attempt, or the widget unmounted): never hold the mic then.
          if (!isThisAttempt() || stateRef.current !== 'connecting') {
            stream.getTracks().forEach((t) => t.stop())
            if (isThisAttempt()) handleMicOk()
            return
          }
          handleMicOk()
          releaseWarmMic()
          warmMicRef.current = stream
        },
        (err: unknown) => {
          if (isThisAttempt()) handleMicError(err)
        },
      )
    }

    try {
      const analyticsContext = opts.analytics?.()
      const sess = await createWidgetSession(opts.publishableKey, opts.apiBase, {
        language: opts.language,
        voice: opts.voice,
        context: opts.context,
        analyticsDistinctId: analyticsContext?.distinctId,
        analyticsReplayUrl: analyticsContext?.replaySessionUrl,
      })
      if (!isThisAttempt()) return
      sessionRef.current = sess
      setSession(sess)
    } catch (err) {
      if (!isThisAttempt()) return
      if (err instanceof WidgetAPIError) failSetup(err.code, err.message)
      else failSetup('unknown', 'Unable to connect.')
    }
  }, [opts.publishableKey, opts.apiBase, opts.language, opts.voice, opts.context, opts.analytics, state, failSetup, releaseWarmMic, handleMicOk, handleMicError, resetMic])

  const disconnect = useCallback(() => {
    handleDisconnect()
  }, [handleDisconnect])

  const toggleMute = useCallback(() => setMuted(m => !m), [])

  const retryMic = useCallback(() => {
    setMicSilent(false)
    if (session) {
      // In a call: unmute and have the AudioHandler restart LiveKit's mic.
      resetMic()
      setMuted(false)
      setMicRetryNonce((n) => n + 1)
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      handleMicError(new TypeError('navigator.mediaDevices is unavailable'))
      return
    }
    const attempt = attemptRef.current
    const stillHere = () => mountedRef.current && attemptRef.current === attempt
    navigator.mediaDevices.getUserMedia({ audio: true }).then(
      (stream) => {
        // Keep it warm only for the same, still-connecting attempt of a
        // mounted widget (as connect() does); otherwise release it at once.
        if (stillHere() && stateRef.current === 'connecting' && !warmMicRef.current) {
          warmMicRef.current = stream
        } else {
          stream.getTracks().forEach((t) => t.stop())
        }
        if (stillHere()) handleMicOk()
      },
      (err: unknown) => {
        if (stillHere()) handleMicError(err)
      },
    )
  }, [session, handleMicOk, handleMicError, resetMic])

  // Connected with neither a mic nor an error for the whole window: the
  // permission prompt is sitting unanswered (or getUserMedia hung).
  useEffect(() => {
    setMicPromptPending(false)
    if (state !== 'connected' || micBase !== 'unknown') return
    const id = setTimeout(() => setMicPromptPending(true), PROMPT_WINDOW_MS)
    return () => clearTimeout(id)
  }, [state, micBase, micRetryNonce])

  // Blocked: if the visitor allows the mic from the browser's site settings,
  // pick it up without making them press retry.
  const retryMicRef = useRef(retryMic)
  retryMicRef.current = retryMic
  useEffect(() => {
    if (micBase !== 'denied' || typeof navigator === 'undefined' || !navigator.permissions?.query) return
    let status: PermissionStatus | null = null
    let cancelled = false
    const onChange = () => {
      if (status?.state === 'granted') retryMicRef.current()
    }
    navigator.permissions
      .query({ name: 'microphone' as PermissionName })
      .then((s) => {
        if (cancelled) return
        status = s
        s.addEventListener('change', onChange)
      })
      .catch(() => {}) // 'microphone' isn't queryable in every browser
    return () => {
      cancelled = true
      status?.removeEventListener('change', onChange)
    }
  }, [micBase])

  const micStatus = effectiveMicStatus({
    base: micUnpublished && state !== 'connected' ? 'unknown' : micBase,
    silent: micSilent,
    promptPending: micPromptPending,
    connected: state === 'connected',
    muted,
  })
  const hardIssue = isMicIssue(micStatus) && micStatus !== 'silent' && micStatus !== 'prompt'
  const micIssueReason = hardIssue ? micReason : undefined
  const micIssueErrorName = hardIssue ? micErrorName : undefined
  const micMessage = isMicIssue(micStatus) ? micIssueMessage(micStatus, micIssueReason) : undefined
  const micIssue: MicIssue | undefined = useMemo(() => {
    if (!isMicIssue(micStatus)) return undefined
    return {
      kind: micStatus,
      message: micIssueMessage(micStatus, micIssueReason),
      ...(micIssueErrorName ? { errorName: micIssueErrorName } : {}),
      ...(micIssueReason ? { reason: micIssueReason } : {}),
    }
  }, [micStatus, micIssueReason, micIssueErrorName])

  // Tell the host once per kind per call attempt.
  useEffect(() => {
    if (!micIssue || reportedMicIssuesRef.current.has(micIssue.kind)) return
    reportedMicIssuesRef.current.add(micIssue.kind)
    onMicIssueRef.current?.(micIssue)
  }, [micIssue])

  const handleCallMicError = useCallback((err: unknown) => {
    handleMicError(err)
    if (!agentConnectedRef.current && isPublishError(err)) setMicUnpublished(true)
  }, [handleMicError])

  // AudioHandler reports only while its own call is the current one.
  const callHandlers = useMemo(
    () => guardToCall(session, () => sessionRef.current, {
      onAgentConnected: handleAgentConnected,
      onDisconnected: handleRoomDisconnected,
      onMicPublished: handleMicOk,
      onMicError: handleCallMicError,
      onMicSilence: setMicSilent,
    }),
    [session, handleAgentConnected, handleRoomDisconnected, handleMicOk, handleCallMicError],
  )

  const audio: ReactNode = session
    ? createElement(
        LiveKitRoom,
        {
          token: session.token,
          serverUrl: session.server_url,
          audio: !muted,
          video: false,
          connect: true,
        },
        createElement(AudioHandler, {
          muted,
          onAudioLevel: setAudioLevel,
          ...callHandlers,
          micRetryNonce,
        }),
      )
    : null

  return {
    state,
    connect,
    disconnect,
    toggleMute,
    isMuted: muted,
    error,
    errorCode,
    agentName: session?.agent_name,
    audioLevel: 0, // deprecated — use audioLevelRef for real-time reads
    audioLevelRef,
    audio,
    micStatus,
    micMessage,
    micIssue,
    retryMic,
  }
}
