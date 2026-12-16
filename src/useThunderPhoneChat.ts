import { createElement, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChatController, effectiveChannels, warnNoChannel, type ChatStatus } from './chat'
import type { ChatEndReason, ChatMessage, WidgetChannels } from './types'

export interface UseThunderPhoneChatOptions {
  publishableKey: string
  apiBase?: string
  /** Optional factual website/page context, sent when the chat starts. */
  context?: string
  /** Optional language code or locale, e.g. "en", "es", or "fr-FR". */
  language?: string
  /** Optional variables for the agent, sent when the chat starts. */
  variables?: Record<string, unknown>
  /**
   * Narrow the channels the key offers (`'voice'`, `'text'` or `'both'`).
   * Text chat is `available` only when both the key and this allow it.
   */
  channels?: WidgetChannels
  /** Called when starting the chat or sending a message fails. */
  onError?: (error: { error: string; message: string }) => void
}

export interface UseThunderPhoneChatReturn {
  /** Text chat is on for this key (and not narrowed away by `channels`). */
  available: boolean
  /**
   * The channels to offer: the key's config narrowed by `channels`; `'voice'`
   * until it loads or if it fails. Null when `channels` and the key share no
   * channel: offer nothing.
   */
  channels: WidgetChannels | null
  /** The key's config request has finished (either way). */
  configLoaded: boolean
  /** The open chat's id, or null. */
  chatId: string | null
  /** Visitor and agent messages, oldest first. */
  messages: ChatMessage[]
  /**
   * `idle` no chat; `starting` opening one; `open` ready for a message;
   * `sending` waiting for the agent's reply; `ended` the chat is over
   * (see `endReason`); `error` the last start or message failed (see `error`).
   */
  status: ChatStatus
  /** Visitor-facing text for the last failure. */
  error: string | undefined
  /** API error code for the last failure, e.g. `rate_limited` or `turnstile_failed`. */
  errorCode: string | undefined
  /** Whether `retry()` can redo the failed start or message. */
  canRetry: boolean
  /** Why the chat ended: `visitor_closed`, `agent_ended`, `idle` or `cap`; null if not known. */
  endReason: ChatEndReason | null
  /** Start a chat (also starts a new one after the last ended). */
  start: () => Promise<void>
  /** Send a message (1 to 1000 characters) while the chat is open. */
  sendMessage: (text: string) => Promise<void>
  /** Retry the failed start or message. */
  retry: () => Promise<void>
  /** End the chat and forget it. */
  end: () => void
  /**
   * Render this inside your chat UI when it is not null: Cloudflare Turnstile
   * draws a challenge there if it needs the visitor to click. Null when the
   * key needs no Turnstile.
   */
  turnstile: ReactNode
}

/**
 * Website text chat with the agent behind a publishable key. Loads the key's
 * config once per mount and reopens a chat this browser tab left open.
 */
export function useThunderPhoneChat(opts: UseThunderPhoneChatOptions): UseThunderPhoneChatReturn {
  const turnstileRef = useRef<HTMLDivElement | null>(null)
  const [controller] = useState(() => new ChatController(opts))
  controller.setOptions({ ...opts, getTurnstileContainer: () => turnstileRef.current })

  useEffect(() => {
    void controller.init()
    return () => controller.dispose()
  }, [controller, opts.publishableKey, opts.apiBase])

  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  const channels = effectiveChannels(snap.config?.channels, opts.channels)
  const configChannels = snap.config?.channels
  useEffect(() => {
    if (channels === null && configChannels) warnNoChannel(opts.publishableKey, configChannels, opts.channels)
  }, [channels, configChannels, opts.publishableKey, opts.channels])

  const [actions] = useState(() => ({
    start: () => controller.start(),
    sendMessage: (text: string) => controller.sendMessage(text),
    retry: () => controller.retry(),
    end: () => controller.end(),
  }))

  return {
    available: channels === 'text' || channels === 'both',
    channels,
    configLoaded: snap.configLoaded,
    chatId: snap.chatId,
    messages: snap.messages,
    status: snap.status,
    error: snap.error,
    errorCode: snap.errorCode,
    canRetry: snap.canRetry,
    endReason: snap.endReason,
    ...actions,
    turnstile: snap.config?.turnstile_site_key
      ? createElement('div', { ref: turnstileRef, className: 'tp-turnstile' })
      : null,
  }
}
