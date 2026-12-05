import { useEffect, useRef, useCallback } from 'react'
import { useRoomContext } from '@livekit/components-react'
import {
  RoomEvent,
  Track,
  type LocalTrackPublication,
  type RemoteTrackPublication,
  type RemoteParticipant,
} from 'livekit-client'
import { SilenceDetector, peakAmplitude } from './micStatus'

/** How often the local mic is checked for silence. Independent of rAF so it keeps a steady pace. */
const SILENCE_CHECK_MS = 200

interface AudioHandlerProps {
  onAgentConnected: () => void
  onDisconnected: () => void
  muted: boolean
  /** Called ~60 times/sec with a 0–1 audio level (max of local + remote). */
  onAudioLevel?: (level: number) => void
  /** The local mic track was published (the browser gave us a working mic). */
  onMicPublished?: () => void
  /** Enabling or publishing the mic failed (getUserMedia or LiveKit error). */
  onMicError?: (error: unknown) => void
  /** The live, unmuted mic went near-silent for the whole window (true) or picked up sound again (false). */
  onMicSilence?: (silent: boolean) => void
  /** Bump to restart the mic (re-acquire the device, or re-enable it if it never published). */
  micRetryNonce?: number
}

interface MicCallbacks {
  onMicPublished?: () => void
  onMicError?: (error: unknown) => void
  onMicSilence?: (silent: boolean) => void
}

const NO_MIC_CALLBACKS: MicCallbacks = {}

interface AnalyserHandle {
  ctx: AudioContext
  remoteAnalyser: AnalyserNode
  remoteSource: MediaStreamAudioSourceNode | null
  /** Time-domain analyser on the agent's audio: is the agent speaking? */
  remoteProbe: AnalyserNode | null
  localAnalyser: AnalyserNode | null
  /** Separate time-domain analyser on the local mic, for silence detection. */
  localProbe: AnalyserNode | null
  localSource: MediaStreamAudioSourceNode | null
  /** The track the local nodes are wired to; LiveKit swaps it on restart/device change. */
  localTrack: MediaStreamTrack | null
  raf: number
}

export function AudioHandler({
  onAgentConnected, onDisconnected, muted, onAudioLevel,
  onMicPublished, onMicError, onMicSilence, micRetryNonce = 0,
}: AudioHandlerProps) {
  const room = useRoomContext()
  const audioRef = useRef<HTMLAudioElement>(null)
  const handleRef = useRef<AnalyserHandle | null>(null)

  // Callbacks via refs so the room listeners and timers never go stale.
  // Once unmounted they become no-ops: LiveKit can settle a publish long
  // after the call ended (a deferred 408 when the visitor answers the prompt
  // after hanging up), and that must not touch the next call or an idle widget.
  // (Toggled in an effect, not swapped once, so React StrictMode's
  // unmount/remount in development keeps working.)
  const latestMicCallbacksRef = useRef<MicCallbacks>({ onMicPublished, onMicError, onMicSilence })
  latestMicCallbacksRef.current = { onMicPublished, onMicError, onMicSilence }
  const micCallbacksRef = useRef<MicCallbacks>(NO_MIC_CALLBACKS)
  useEffect(() => {
    micCallbacksRef.current = {
      onMicPublished: () => latestMicCallbacksRef.current.onMicPublished?.(),
      onMicError: (err) => latestMicCallbacksRef.current.onMicError?.(err),
      onMicSilence: (silent) => latestMicCallbacksRef.current.onMicSilence?.(silent),
    }
    return () => {
      micCallbacksRef.current = NO_MIC_CALLBACKS
    }
  }, [])
  const mutedRef = useRef(muted)
  mutedRef.current = muted

  const detectorRef = useRef<SilenceDetector | null>(null)
  if (!detectorRef.current) detectorRef.current = new SilenceDetector()
  const reportedSilentRef = useRef(false)
  const reportSilent = useCallback((silent: boolean) => {
    if (reportedSilentRef.current === silent) return
    reportedSilentRef.current = silent
    micCallbacksRef.current.onMicSilence?.(silent)
  }, [])

  // Toggle local microphone when muted state changes
  useEffect(() => {
    detectorRef.current?.reset()
    reportSilent(false)
    room.localParticipant.setMicrophoneEnabled(!muted).catch((err: unknown) => {
      // Muting can't leave the visitor unheard; only report failures to turn the mic on.
      if (!muted) micCallbacksRef.current.onMicError?.(err)
    })
  }, [muted, room, reportSilent])

  // Wire up the local mic analysers once the mic track is published, and
  // rewire them if LiveKit replaces the track (restart, device change).
  const wireLocalMic = useCallback(() => {
    const h = handleRef.current
    if (!h) return // no handle yet

    const micPub = room.localParticipant.getTrackPublication(Track.Source.Microphone)
    const micTrack = micPub?.track?.mediaStreamTrack
    if (!micTrack || micTrack === h.localTrack) return

    try {
      h.localSource?.disconnect()
    } catch {
      // ignore
    }
    h.localAnalyser = null
    h.localProbe = null
    h.localSource = null
    h.localTrack = micTrack
    detectorRef.current?.reset()

    try {
      const stream = new MediaStream([micTrack])
      const source = h.ctx.createMediaStreamSource(stream)
      const analyser = h.ctx.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.4
      source.connect(analyser)
      // 2048 samples is ~43 ms at 48 kHz, read every 200 ms: we see about
      // 21% of the signal. That's fine for a PEAK threshold at -90 dBFS: a
      // working mic's processed signal is never that low for long, so any
      // window we sample shows it; a dead input is zeros in every window.
      const probe = h.ctx.createAnalyser()
      probe.fftSize = 2048
      source.connect(probe)
      h.localAnalyser = analyser
      h.localProbe = probe
      h.localSource = source
    } catch {
      // ignore
    }
  }, [room])

  // Silence check: the live, unmuted mic carrying near-digital silence for
  // the whole window, counted only while the agent is quiet. See SILENCE_*
  // and REMOTE_* in micStatus.ts for the thresholds.
  useEffect(() => {
    const detector = detectorRef.current!
    let buf: Float32Array<ArrayBuffer> | null = null
    let remoteBuf: Float32Array<ArrayBuffer> | null = null
    const id = setInterval(() => {
      wireLocalMic()
      const h = handleRef.current
      const probe = h?.localProbe
      if (!h || !probe || mutedRef.current || h.ctx.state !== 'running') {
        // Nothing we can judge right now: don't count it toward the window.
        detector.reset()
        reportSilent(false)
        return
      }
      if (!buf || buf.length !== probe.fftSize) buf = new Float32Array(probe.fftSize)
      probe.getFloatTimeDomainData(buf)
      let remotePeak = 0
      const remoteProbe = h.remoteProbe
      if (remoteProbe) {
        if (!remoteBuf || remoteBuf.length !== remoteProbe.fftSize) remoteBuf = new Float32Array(remoteProbe.fftSize)
        remoteProbe.getFloatTimeDomainData(remoteBuf)
        remotePeak = peakAmplitude(remoteBuf)
      }
      reportSilent(detector.push(peakAmplitude(buf), performance.now(), remotePeak))
    }, SILENCE_CHECK_MS)
    return () => clearInterval(id)
  }, [wireLocalMic, reportSilent])

  // Retry: restart the published mic (re-acquires the device) or, if it never
  // published, enable it again. Skips the initial render.
  const lastRetryRef = useRef(micRetryNonce)
  useEffect(() => {
    if (micRetryNonce === lastRetryRef.current) return
    lastRetryRef.current = micRetryNonce
    detectorRef.current?.reset()
    reportSilent(false)
    const lp = room.localParticipant
    const track = lp.getTrackPublication(Track.Source.Microphone)?.audioTrack
    const restart = track ? track.restartTrack() : lp.setMicrophoneEnabled(true).then(() => undefined)
    restart.then(
      () => {
        if (lp.getTrackPublication(Track.Source.Microphone)?.track) micCallbacksRef.current.onMicPublished?.()
      },
      (err: unknown) => micCallbacksRef.current.onMicError?.(err),
    )
  }, [micRetryNonce, room, reportSilent])

  // Start the combined analyser (remote + local) tick loop
  const startAnalyser = useCallback((remoteStream: MediaStream) => {
    if (!onAudioLevel) return
    if (handleRef.current) return

    try {
      const ctx = new AudioContext()
      const remoteSource = ctx.createMediaStreamSource(remoteStream)
      const remoteAnalyser = ctx.createAnalyser()
      remoteAnalyser.fftSize = 256
      remoteAnalyser.smoothingTimeConstant = 0.5
      remoteSource.connect(remoteAnalyser)
      const remoteProbe = ctx.createAnalyser()
      remoteProbe.fftSize = 2048
      remoteSource.connect(remoteProbe)

      const remoteData = new Uint8Array(remoteAnalyser.frequencyBinCount)
      const localData = new Uint8Array(remoteAnalyser.frequencyBinCount)

      const getLevel = (analyser: AnalyserNode, buf: Uint8Array<ArrayBuffer>): number => {
        analyser.getByteFrequencyData(buf)
        const bins = Math.min(24, buf.length)
        let sum = 0
        for (let i = 0; i < bins; i++) sum += buf[i]
        return sum / bins / 255
      }

      const h: AnalyserHandle = {
        ctx, remoteAnalyser, remoteSource, remoteProbe,
        localAnalyser: null, localProbe: null, localSource: null, localTrack: null, raf: 0,
      }
      handleRef.current = h

      const tick = () => {
        const remoteLevel = getLevel(h.remoteAnalyser, remoteData)
        const localLevel = h.localAnalyser ? getLevel(h.localAnalyser, localData) : 0
        onAudioLevel(Math.max(remoteLevel, localLevel))
        h.raf = requestAnimationFrame(tick)
      }
      h.raf = requestAnimationFrame(tick)

      // Try to wire local mic immediately (may not be published yet)
      wireLocalMic()
    } catch {
      // degrade gracefully
    }
  }, [onAudioLevel, wireLocalMic])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      const h = handleRef.current
      if (h) {
        cancelAnimationFrame(h.raf)
        h.ctx.close().catch(() => {})
        handleRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    let didSignalConnected = false
    const signalConnected = () => {
      if (didSignalConnected) return
      didSignalConnected = true
      onAgentConnected()
    }

    if (room.remoteParticipants.size > 0) signalConnected()

    const handleParticipantConnected = () => signalConnected()
    const handleDisconnect = () => onDisconnected()

    // When the local mic track is published, wire the local analyser and
    // tell the hook the mic works.
    const handleLocalTrackPublished = (pub: LocalTrackPublication) => {
      wireLocalMic()
      if (pub.source === Track.Source.Microphone) micCallbacksRef.current.onMicPublished?.()
    }
    // getUserMedia failures inside LiveKit (including LiveKitRoom's own
    // audio={true} publish, whose promise we never see).
    const handleMediaDevicesError = (error: Error, kind?: MediaDeviceKind) => {
      if (kind && kind !== 'audioinput') return
      if (mutedRef.current) return
      micCallbacksRef.current.onMicError?.(error)
    }
    if (room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track) {
      micCallbacksRef.current.onMicPublished?.()
    }

    const attachTrack = (
      track: { kind: Track.Kind; mediaStreamTrack: MediaStreamTrack },
      _pub: RemoteTrackPublication,
      _participant: RemoteParticipant,
    ) => {
      if (track.kind !== Track.Kind.Audio || !audioRef.current) return

      // Playback via <audio> element
      const existing = audioRef.current.srcObject as MediaStream | null
      if (existing) {
        existing.addTrack(track.mediaStreamTrack)
      } else {
        const stream = new MediaStream([track.mediaStreamTrack])
        audioRef.current.srcObject = stream
        audioRef.current.play().catch(() => {})
        // Start the analyser with this first remote stream
        startAnalyser(new MediaStream([track.mediaStreamTrack]))
      }

      signalConnected()
    }

    room.on(RoomEvent.ParticipantConnected, handleParticipantConnected)
    room.on(RoomEvent.Disconnected, handleDisconnect)
    room.on(RoomEvent.TrackSubscribed, attachTrack)
    room.on(RoomEvent.LocalTrackPublished, handleLocalTrackPublished)
    room.on(RoomEvent.MediaDevicesError, handleMediaDevicesError)

    // Handle already-subscribed tracks
    const initialTracks: MediaStreamTrack[] = []
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) {
        if (pub.track && pub.isSubscribed && pub.track.kind === Track.Kind.Audio) {
          initialTracks.push(pub.track.mediaStreamTrack)
        }
      }
    }
    if (initialTracks.length > 0) {
      if (audioRef.current) {
        audioRef.current.srcObject = new MediaStream(initialTracks)
        audioRef.current.play().catch(() => {})
      }
      startAnalyser(new MediaStream(initialTracks))
      signalConnected()
    }

    return () => {
      room.off(RoomEvent.ParticipantConnected, handleParticipantConnected)
      room.off(RoomEvent.Disconnected, handleDisconnect)
      room.off(RoomEvent.TrackSubscribed, attachTrack)
      room.off(RoomEvent.LocalTrackPublished, handleLocalTrackPublished)
      room.off(RoomEvent.MediaDevicesError, handleMediaDevicesError)
    }
  }, [room, onAgentConnected, onDisconnected, startAnalyser, wireLocalMic])

  return <audio ref={audioRef} autoPlay />
}
