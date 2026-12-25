import type { ConnectionFailure } from './connection'
import type { MicIssue } from './micStatus'

export interface WidgetSessionResponse {
  call_id: number
  token: string
  room_name: string
  server_url: string
  agent_name: string
}

export interface WidgetError {
  error: string
  message: string
}

/** Which ways a visitor can reach the agent: talk, type, or both. */
export type WidgetChannels = 'voice' | 'text' | 'both'

/** GET /widget/config */
export interface WidgetConfig {
  channels: WidgetChannels
  /** Cloudflare Turnstile site key; when set, starting a chat needs a Turnstile token. */
  turnstile_site_key: string | null
}

export interface ChatMessage {
  role: 'visitor' | 'agent'
  text: string
}

/** Why a chat ended: `visitor_closed`, `agent_ended`, `idle` or `cap`. */
export type ChatEndReason = string

/** POST /widget/chat */
export interface StartChatResponse {
  chat_id: string
  chat_token: string
  messages: ChatMessage[]
  ended: boolean
  end_reason: ChatEndReason | null
}

/** POST /widget/chat/<id>/messages */
export interface ChatReplyResponse {
  chat_id: string
  messages: ChatMessage[]
  ended: boolean
  end_reason: ChatEndReason | null
}

/** GET /widget/chat/<id>/messages: the whole visible transcript. */
export type ChatTranscriptResponse = ChatReplyResponse

/** POST /widget/chat/<id>/end */
export interface ChatEndResponse {
  ended: boolean
}

export type WidgetState = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error'

export type WidgetPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'

export type WidgetTheme = 'light' | 'dark'

export interface WidgetAnalyticsContext {
  /** Host page's analytics distinct id (e.g. PostHog), read at call time. */
  distinctId?: string
  /** Session-replay deep-link for the visitor's current recording. */
  replaySessionUrl?: string
}

export interface ThunderPhoneWidgetProps {
  publishableKey: string
  apiBase?: string
  /**
   * Optional per-session language code or locale, e.g. "en", "es", or "fr-FR".
   */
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
  onError?: (error: WidgetError) => void
  /** Called when a call was set up but its voice connection never came up, before `onDisconnect`. `onError` isn't called for this. */
  onConnectionFailed?: (failure: ConnectionFailure) => void
  /**
   * Called when we can't hear the visitor (mic blocked, missing, failing,
   * prompt unanswered, or silent on a live call); once per kind per call.
   * The widget also shows the visitor what to do about it.
   */
  onMicIssue?: (issue: MicIssue) => void
  /**
   * Show the built-in notice telling the visitor we can't hear them and how
   * to fix it. Defaults to `true`. With `false`, nothing is drawn, but
   * `onMicIssue` still fires.
   */
  micNotice?: boolean
  className?: string
  /**
   * Which ways the visitor can reach the agent: `'voice'`, `'text'` or
   * `'both'`. Narrows what the publishable key allows (set per widget in
   * ThunderPhone); it can never turn on a channel the key does not offer.
   * Omitted: whatever the key offers. Voice only if the key's settings can't
   * be loaded. Nothing is rendered (with a console warning) when the prop
   * and the key share no channel.
   */
  channels?: WidgetChannels
  /**
   * Play a ringtone while connecting. Opt-in — disabled by default.
   * - `true` plays the default ringtone from the ThunderPhone CDN.
   * - A string URL plays a custom audio file.
   * - `false` or omitted disables the ringtone.
   */
  ringtone?: boolean | string
  /**
   * Fixed position on the viewport. Defaults to `'bottom-right'`.
   */
  position?: WidgetPosition
  /**
   * Primary accent color for the widget. Any valid CSS color.
   * Defaults to `'#6366f1'` (indigo).
   */
  primaryColor?: string
  /**
   * Title text shown in the widget and its chat panel. Defaults to
   * `'Voice assistant'`, or `'Chat assistant'` when only text chat is on
   * and while a chat is open.
   */
  title?: string
  /**
   * Color theme. `'light'` (default) or `'dark'`.
   */
  theme?: WidgetTheme
}
