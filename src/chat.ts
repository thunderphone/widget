import {
  WidgetAPIError,
  endChat,
  getChatMessages,
  getWidgetConfig,
  sendChatMessage,
  startChat,
  type ChatCredentials,
} from './api'
import { getTurnstileToken, loadTurnstile } from './turnstile'
import type { ChatEndReason, ChatMessage, WidgetChannels, WidgetConfig } from './types'

/** The API rejects longer messages; the widget's input stops at this length. */
export const MAX_CHAT_MESSAGE_LENGTH = 1000

export type ChatStatus = 'idle' | 'starting' | 'open' | 'sending' | 'ended' | 'error'

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

const offers = (channels: WidgetChannels, channel: 'voice' | 'text') =>
  channels === 'both' || channels === channel

/**
 * The channels the widget shows: the key's config narrowed by the `channels`
 * prop. The prop can only take channels away. Without a config (still
 * loading, or the request failed) the widget is voice only, as before chat
 * existed. Null when the prop and the key share no channel: there is
 * nothing the visitor could use, so the widget shows nothing.
 */
export function effectiveChannels(
  config: WidgetChannels | null | undefined,
  requested?: WidgetChannels,
): WidgetChannels | null {
  if (!config) return 'voice'
  const want = requested ?? 'both'
  const voice = offers(config, 'voice') && offers(want, 'voice')
  const text = offers(config, 'text') && offers(want, 'text')
  if (voice && text) return 'both'
  if (text) return 'text'
  if (voice) return 'voice'
  return null
}

const warnedNoChannel = new Set<string>()

/** Tell the developer once per key and prop why the widget shows nothing. */
export function warnNoChannel(publishableKey: string, config: WidgetChannels, requested: WidgetChannels | undefined): void {
  const id = `${publishableKey}|${config}|${requested}`
  if (warnedNoChannel.has(id) || typeof console === 'undefined') return
  warnedNoChannel.add(id)
  console.warn(
    `ThunderPhone: channels="${requested}" has nothing in common with this key's setting ("${config}"), ` +
      'so the widget shows nothing. Change the prop, or the widget\'s setting in ThunderPhone.',
  )
}

// ---------------------------------------------------------------------------
// sessionStorage: the open chat survives a page reload
// ---------------------------------------------------------------------------

export function chatStorageKey(publishableKey: string): string {
  return `thunderphone:chat:${publishableKey}`
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null // blocked (sandboxed iframe, some privacy modes)
  }
}

export function loadStoredChat(publishableKey: string): ChatCredentials | null {
  try {
    const raw = storage()?.getItem(chatStorageKey(publishableKey))
    if (!raw) return null
    const data = JSON.parse(raw) as { chat_id?: unknown; chat_token?: unknown }
    if (typeof data.chat_id !== 'string' || typeof data.chat_token !== 'string') return null
    return { chatId: data.chat_id, chatToken: data.chat_token }
  } catch {
    return null
  }
}

export function saveStoredChat(publishableKey: string, chat: ChatCredentials): void {
  try {
    storage()?.setItem(
      chatStorageKey(publishableKey),
      JSON.stringify({ chat_id: chat.chatId, chat_token: chat.chatToken }),
    )
  } catch {
    // Quota or blocked storage: the chat still works, it just won't survive a reload.
  }
}

export function clearStoredChat(publishableKey: string): void {
  try {
    storage()?.removeItem(chatStorageKey(publishableKey))
  } catch {
    // nothing to clear
  }
}

/** Errors that mean the stored chat is gone for good. */
const CHAT_GONE = new Set(['chat_ended', 'chat_not_found', 'invalid_chat_token'])

/**
 * Errors on a message that end the chat on the server: the widget or chat was
 * turned off mid-chat, or the business's account can't pay for more replies.
 */
const CHAT_ENDED_ON_SEND = new Set([
  'agent_widget_off',
  'chat_unavailable',
  'insufficient_balance',
  'spending_limit_reached',
])

/**
 * A reloaded chat whose last message is the visitor's still has the agent's
 * reply in flight: fetch the transcript again after these delays.
 */
export const RESTORE_REFETCH_DELAYS_MS = [3_000, 10_000]

/** How long start() waits for the UI to render its Turnstile container. */
const CONTAINER_WAIT_MS = 500

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------
// Visitor-facing error text
// ---------------------------------------------------------------------------

export const TURNSTILE_FAILED_MESSAGE = "Couldn't verify you're a person. Try again."

export function chatErrorMessage(code: string, serverMessage?: string): string {
  switch (code) {
    case 'turnstile_failed':
    case 'turnstile_required':
      return TURNSTILE_FAILED_MESSAGE
    case 'network_error':
      return "Couldn't reach us. Check your connection and try again."
    case 'rate_limited':
    case 'busy':
      return 'Too many messages at once. Wait a moment and try again.'
    case 'too_many_chats':
      return 'Too many chats right now. Try again in a moment.'
    case 'message_too_long':
      return `Messages can be up to ${MAX_CHAT_MESSAGE_LENGTH} characters.`
    default:
      return serverMessage || 'Something went wrong. Try again.'
  }
}

// ---------------------------------------------------------------------------
// Controller: all chat state and requests, independent of React
// ---------------------------------------------------------------------------

export interface ChatControllerOptions {
  publishableKey: string
  apiBase?: string
  /** Sent with POST /widget/chat, as with the voice session. */
  context?: string
  language?: string
  variables?: Record<string, unknown>
  channels?: WidgetChannels
  onError?: (error: { error: string; message: string }) => void
  /** Where Turnstile may draw a challenge; a temporary element on <body> otherwise. */
  getTurnstileContainer?: () => HTMLElement | null
}

export interface ChatSnapshot {
  /** The key's config, or null while loading or when it couldn't be loaded. */
  config: WidgetConfig | null
  configLoaded: boolean
  chatId: string | null
  messages: ChatMessage[]
  status: ChatStatus
  error: string | undefined
  errorCode: string | undefined
  /** Whether retry() can redo the failed start or message. */
  canRetry: boolean
  endReason: ChatEndReason | null
}

type Failed = { kind: 'start' } | { kind: 'send'; text: string; index: number }

const INITIAL: ChatSnapshot = {
  config: null,
  configLoaded: false,
  chatId: null,
  messages: [],
  status: 'idle',
  error: undefined,
  errorCode: undefined,
  canRetry: false,
  endReason: null,
}

export class ChatController {
  private state: ChatSnapshot = INITIAL
  private listeners = new Set<() => void>()
  /** Bumped by init, dispose, start and end: results from before are dropped. */
  private generation = 0
  private chat: ChatCredentials | null = null
  private failed: Failed | null = null

  constructor(private opts: ChatControllerOptions) {}

  setOptions(opts: ChatControllerOptions): void {
    this.opts = opts
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): ChatSnapshot => this.state

  /** Text chat is on for this key and not narrowed away by the `channels` option. */
  get available(): boolean {
    const channels = effectiveChannels(this.state.config?.channels, this.opts.channels)
    return !!channels && offers(channels, 'text')
  }

  private set(patch: Partial<ChatSnapshot>): void {
    this.state = { ...this.state, ...patch, chatId: this.chat?.chatId ?? null, canRetry: !!this.failed }
    this.listeners.forEach((l) => l())
  }

  /** Load the key's config once, then reopen a chat this tab left open. */
  async init(): Promise<void> {
    const gen = ++this.generation
    this.chat = null
    this.failed = null
    this.set(INITIAL)
    const { publishableKey, apiBase } = this.opts
    let config: WidgetConfig | null = null
    try {
      config = await getWidgetConfig(publishableKey, apiBase)
    } catch {
      // Older API or a blocked request: stay voice only, exactly as before.
    }
    if (gen !== this.generation) return
    this.set({ config, configLoaded: true })
    if (!this.available) return

    const stored = loadStoredChat(publishableKey)
    if (!stored) return
    try {
      const transcript = await getChatMessages(publishableKey, apiBase, stored)
      if (gen !== this.generation) return
      if (transcript.ended) {
        clearStoredChat(publishableKey)
        return
      }
      this.chat = stored
      if (transcript.messages[transcript.messages.length - 1]?.role === 'visitor') {
        this.set({ messages: transcript.messages, status: 'sending' })
        void this.catchUp(gen)
      } else {
        this.set({ messages: transcript.messages, status: 'open' })
      }
    } catch (err) {
      if (gen !== this.generation) return
      if (err instanceof WidgetAPIError && CHAT_GONE.has(err.code)) clearStoredChat(publishableKey)
      // Anything else (offline): keep it, so the next page load can try again.
    }
  }

  /**
   * The page reloaded while the agent's reply was in flight: show typing
   * dots and fetch the transcript again until the reply is there.
   */
  private async catchUp(gen: number): Promise<void> {
    const { publishableKey, apiBase } = this.opts
    for (const delay of RESTORE_REFETCH_DELAYS_MS) {
      await sleep(delay)
      const chat = this.chat
      if (gen !== this.generation || !chat) return
      try {
        const transcript = await getChatMessages(publishableKey, apiBase, chat)
        if (gen !== this.generation) return
        if (transcript.ended) {
          this.finish(transcript.messages, transcript.end_reason)
          return
        }
        this.set({ messages: transcript.messages })
        if (transcript.messages[transcript.messages.length - 1]?.role !== 'visitor') break
      } catch (err) {
        if (gen !== this.generation) return
        if (err instanceof WidgetAPIError && CHAT_GONE.has(err.code)) {
          this.finish(this.state.messages, null)
          return
        }
      }
    }
    if (gen === this.generation && this.state.status === 'sending') this.set({ status: 'open' })
  }

  /** The widget unmounted: drop results still in flight. The chat stays open for a reload. */
  dispose(): void {
    this.generation++
  }

  /** Open a new chat (also "Start a new chat" after one ended). */
  async start(): Promise<void> {
    if (!this.available) return
    const { status } = this.state
    if (status === 'starting' || status === 'sending') return
    if (this.chat && status === 'open') return
    const gen = ++this.generation
    const { publishableKey, apiBase, context, language, variables } = this.opts
    this.chat = null
    this.failed = null
    clearStoredChat(publishableKey)
    this.set({ messages: [], status: 'starting', error: undefined, errorCode: undefined, endReason: null })
    try {
      let turnstileToken: string | undefined
      const siteKey = this.state.config?.turnstile_site_key
      if (siteKey) {
        try {
          turnstileToken = await this.turnstileToken(siteKey)
        } catch {
          throw new WidgetAPIError('turnstile_failed', TURNSTILE_FAILED_MESSAGE)
        }
        if (gen !== this.generation) return
      }
      const res = await startChat(publishableKey, apiBase, { context, language, variables, turnstileToken })
      const chat = { chatId: res.chat_id, chatToken: res.chat_token }
      if (gen !== this.generation) {
        // Closed (or unmounted) while it was starting: don't leave it open.
        endChat(publishableKey, apiBase, chat).catch(() => {})
        return
      }
      if (res.ended) {
        this.set({ messages: res.messages, status: 'ended', endReason: res.end_reason })
        return
      }
      this.chat = chat
      saveStoredChat(publishableKey, chat)
      this.set({ messages: res.messages, status: 'open' })
    } catch (err) {
      if (gen !== this.generation) return
      this.failed = { kind: 'start' }
      this.fail(err)
    }
  }

  /** Send the visitor's message; the agent's reply is appended when it arrives. */
  async sendMessage(text: string): Promise<void> {
    const body = text.trim()
    const { status } = this.state
    if (!body || !this.chat || (status !== 'open' && status !== 'error')) return
    if (body.length > MAX_CHAT_MESSAGE_LENGTH) {
      this.fail(new WidgetAPIError('message_too_long', ''))
      return
    }
    let messages = this.state.messages
    // A message that failed and wasn't retried never reached the agent: drop it.
    const failed = this.failed
    if (failed?.kind === 'send' && messages[failed.index]?.text === failed.text) {
      messages = messages.filter((_, i) => i !== failed.index)
    }
    this.failed = null
    messages = [...messages, { role: 'visitor', text: body }]
    await this.deliver(body, messages, messages.length - 1)
  }

  /** Redo whatever failed: the start, or the last message. */
  async retry(): Promise<void> {
    const failed = this.failed
    if (!failed || this.state.status !== 'error') return
    if (failed.kind === 'start') return this.start()
    if (!this.chat) return
    this.failed = null
    await this.deliver(failed.text, this.state.messages, failed.index)
  }

  /** Close the chat: tell the API it's over, forget it, back to idle. */
  end(): void {
    const chat = this.chat
    const { publishableKey, apiBase } = this.opts
    this.generation++
    this.chat = null
    this.failed = null
    clearStoredChat(publishableKey)
    if (chat && this.state.status !== 'ended') endChat(publishableKey, apiBase, chat).catch(() => {})
    this.set({ messages: [], status: 'idle', error: undefined, errorCode: undefined, endReason: null })
  }

  private async deliver(text: string, messages: ChatMessage[], index: number): Promise<void> {
    const chat = this.chat
    if (!chat) return
    const gen = this.generation
    const { publishableKey, apiBase } = this.opts
    this.set({ messages, status: 'sending', error: undefined, errorCode: undefined })
    try {
      const res = await sendChatMessage(publishableKey, apiBase, chat, text)
      if (gen !== this.generation) return
      const next = [...this.state.messages, ...res.messages]
      if (res.ended) this.finish(next, res.end_reason)
      else this.set({ messages: next, status: 'open' })
    } catch (err) {
      if (gen !== this.generation) return
      if (err instanceof WidgetAPIError && (CHAT_GONE.has(err.code) || CHAT_ENDED_ON_SEND.has(err.code))) {
        this.finish(this.state.messages, null)
        return
      }
      this.failed = { kind: 'send', text, index }
      this.fail(err)
    }
  }

  /** The chat is over (agent said goodbye, a cap, or the API says it's gone). */
  private finish(messages: ChatMessage[], endReason: ChatEndReason | null): void {
    this.chat = null
    this.failed = null
    clearStoredChat(this.opts.publishableKey)
    this.set({ messages, status: 'ended', endReason, error: undefined, errorCode: undefined })
  }

  private fail(err: unknown): void {
    const code = err instanceof WidgetAPIError ? err.code : 'unknown'
    const message = chatErrorMessage(code, err instanceof WidgetAPIError ? err.message : undefined)
    this.set({ status: 'error', error: message, errorCode: code })
    this.opts.onError?.({ error: code, message })
  }

  private async turnstileToken(siteKey: string): Promise<string> {
    await loadTurnstile()
    // start() has just opened the panel; give the UI a moment to render
    // the container the challenge belongs in.
    let container = this.opts.getTurnstileContainer?.() ?? null
    for (let waited = 0; !container && this.opts.getTurnstileContainer && waited < CONTAINER_WAIT_MS; waited += 16) {
      await sleep(16)
      container = this.opts.getTurnstileContainer() ?? null
    }
    if (container) return getTurnstileToken(siteKey, container)
    // Headless use without the `turnstile` element rendered: a temporary one.
    const el = document.createElement('div')
    el.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647'
    document.body.appendChild(el)
    try {
      return await getTurnstileToken(siteKey, el)
    } finally {
      el.remove()
    }
  }
}
