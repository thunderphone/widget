import { useEffect, useRef, useState } from 'react'
import { WidgetButton } from './WidgetButton'
import { WidgetStatus } from './WidgetStatus'
import { Waveform } from './Waveform'
import { MicNotice } from './MicNotice'
import { ConnectionNotice } from './ConnectionNotice'
import { CALL_NOT_STARTED_MESSAGE, CONNECTION_FAILED_MESSAGE, CONNECTION_FAILED } from './connection'
import { ChatPanel } from './ChatPanel'
import { useThunderPhone } from './useThunderPhone'
import { useThunderPhoneChat } from './useThunderPhoneChat'
import type { ThunderPhoneWidgetProps, WidgetPosition } from './types'

const MicIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
    <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
    <line x1="12" y1="18" x2="12" y2="22" />
    <line x1="8" y1="22" x2="16" y2="22" />
  </svg>
)

const ChatIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
  </svg>
)

function posStyle(p: WidgetPosition): React.CSSProperties {
  const base: React.CSSProperties = {
    position: 'fixed',
    zIndex: 9999,
    // The bar keeps to its corner when the chat panel above or below is wider.
    alignItems: p.endsWith('right') ? 'flex-end' : 'flex-start',
  }
  switch (p) {
    case 'bottom-right': return { ...base, bottom: 20, right: 20 }
    case 'bottom-left':  return { ...base, bottom: 20, left: 20 }
    case 'top-right':    return { ...base, top: 20, right: 20 }
    case 'top-left':     return { ...base, top: 20, left: 20 }
  }
}

export function ThunderPhoneWidget({
  publishableKey, apiBase, language, voice, context, analytics, onConnect, onDisconnect, onError,
  onConnectionFailed, onMicIssue, micNotice = true, className, ringtone, channels,
  position = 'bottom-right',
  primaryColor,
  title,
  theme = 'light',
}: ThunderPhoneWidgetProps) {
  const resolvedColor = primaryColor ?? (theme === 'dark' ? '#ffffff' : '#000000')

  // Determine if accent is light or dark so we can pick a contrasting icon color
  const isLightAccent = (() => {
    const hex = resolvedColor.replace('#', '')
    if (hex.length < 6) return false
    const r = parseInt(hex.slice(0, 2), 16)
    const g = parseInt(hex.slice(2, 4), 16)
    const b = parseInt(hex.slice(4, 6), 16)
    // Relative luminance formula
    return (r * 299 + g * 587 + b * 114) / 1000 > 150
  })()
  const startIconColor = isLightAccent ? '#000' : '#fff'
  const phone = useThunderPhone({ publishableKey, apiBase, language, voice, context, analytics, onConnect, onDisconnect, onError, onConnectionFailed, onMicIssue, ringtone })
  const chat = useThunderPhoneChat({ publishableKey, apiBase, language, context, channels, onError })
  const levelRef = phone.audioLevelRef

  const voiceOn = chat.channels === 'voice' || chat.channels === 'both'
  const textOn = chat.available
  const chatOpen = textOn && chat.status !== 'idle'
  // Starting a chat instead settles a failed call: don't bring its notice back when the chat closes.
  const [chatSinceFailure, setChatSinceFailure] = useState(false)
  useEffect(() => {
    setChatSinceFailure((seen) => phone.state === 'error' && (seen || chatOpen))
  }, [phone.state, chatOpen])
  const callFailed = phone.state === 'error' && !chatOpen && !chatSinceFailure
  // One title for the bar and the panel; "Voice assistant" only while the bar offers a call.
  const heading = title ?? (voiceOn && !chatOpen ? 'Voice assistant' : 'Chat assistant')
  const subtitle = !chatOpen ? (callFailed ? "Couldn't connect" : 'Available now') : chat.status === 'ended' ? 'Chat ended' : 'Chatting'

  const act = () => {
    if (chatOpen) return // no switching from a chat to a call in v1
    if (phone.state === 'connected') phone.disconnect()
    else if (phone.state === 'idle' || phone.state === 'error' || phone.state === 'disconnected') phone.connect()
  }

  // Closing the chat hands focus back to the control that opened it.
  const startRef = useRef<HTMLButtonElement>(null)
  const typeRef = useRef<HTMLButtonElement>(null)
  const refocusRef = useRef(false)
  const closeChat = () => {
    refocusRef.current = true
    chat.end()
  }
  useEffect(() => {
    if (chat.status !== 'idle' || !refocusRef.current) return
    refocusRef.current = false
    ;(typeRef.current ?? startRef.current)?.focus()
  }, [chat.status])

  const live = phone.state === 'connecting' || phone.state === 'connected'
  const vars = {
    '--tp-accent': resolvedColor,
    '--tp-on-accent': startIconColor,
  } as React.CSSProperties
  // The notice and the chat sit on the side of the bar facing into the page.
  const noticeAbove = position.startsWith('bottom')
  const placement = noticeAbove ? 'above' : 'below'
  const notice = callFailed ? (
    <ConnectionNotice
      message={phone.errorCode === CONNECTION_FAILED ? CONNECTION_FAILED_MESSAGE : CALL_NOT_STARTED_MESSAGE}
      onRetry={phone.connect}
      placement={placement}
    />
  ) : micNotice && phone.micIssue ? (
    <MicNotice
      status={phone.micIssue.kind}
      message={phone.micIssue.message}
      onRetry={phone.retryMic}
      placement={placement}
    />
  ) : null
  const panel = chatOpen ? (
    <ChatPanel chat={chat} title={heading} placement={placement} onClose={closeChat} />
  ) : null

  // The `channels` prop and the key share no channel (the hook warns): show nothing.
  if (chat.channels === null) return null

  return (
    <div
      className={`tp-widget tp--${theme} ${className || ''}`}
      style={{ ...posStyle(position), ...vars }}
    >
      {noticeAbove && panel}
      {noticeAbove && notice}
      <div className={`tp-bar${textOn ? ' tp-bar--chat' : ''}`}>
        {/* Left: waveform or connecting dot */}
        {phone.state === 'connected' && <Waveform levelRef={levelRef} />}
        {phone.state === 'connecting' && <span className="tp-dot" />}
        {!live && voiceOn && <Waveform />}

        {/* Center: text */}
        <div className="tp-meta">
          <span className="tp-name">{live ? (phone.agentName || heading) : heading}</span>
          {live ? (
            <WidgetStatus state={phone.state} agentName={null} errorMessage={phone.error} />
          ) : (
            <span className="tp-sub">{subtitle}</span>
          )}
        </div>

        {/* Right: controls */}
        {live ? (
          <WidgetButton state={phone.state} muted={phone.isMuted} onClick={act} onMuteToggle={phone.toggleMute} />
        ) : (
          <>
            {voiceOn && textOn && !chatOpen && (
              <button ref={typeRef} className="tp-type" onClick={() => void chat.start()} type="button">
                Type instead
              </button>
            )}
            {voiceOn ? (
              <button
                ref={startRef}
                className="tp-start"
                onClick={act}
                type="button"
                aria-label="Start call"
                disabled={chatOpen}
                style={{ color: startIconColor }}
              >
                <MicIcon size={16} />
              </button>
            ) : (
              <button
                ref={startRef}
                className="tp-start"
                onClick={() => void chat.start()}
                type="button"
                aria-label="Start chat"
                disabled={chatOpen}
                style={{ color: startIconColor }}
              >
                <ChatIcon size={16} />
              </button>
            )}
          </>
        )}
      </div>
      {!noticeAbove && notice}
      {!noticeAbove && panel}
      {phone.audio}
    </div>
  )
}
