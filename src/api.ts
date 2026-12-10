import type {
  ChatEndResponse,
  ChatMessage,
  ChatReplyResponse,
  ChatTranscriptResponse,
  StartChatResponse,
  WidgetChannels,
  WidgetConfig,
  WidgetSessionResponse,
  WidgetError,
} from './types'

const DEFAULT_API_BASE = 'https://api.thunderphone.com/v1'

export class WidgetAPIError extends Error {
  constructor(public code: string, message: string) {
    super(message)
    this.name = 'WidgetAPIError'
  }
}

export interface CreateWidgetSessionOptions {
  language?: string
  voice?: string
  context?: string
  analyticsDistinctId?: string
  analyticsReplayUrl?: string
}

export async function createWidgetSession(
  publishableKey: string,
  apiBase?: string,
  options: CreateWidgetSessionOptions = {},
): Promise<WidgetSessionResponse> {
  const base = apiBase || DEFAULT_API_BASE
  const body: Record<string, string> = {}
  if (options.language) body.language = options.language
  if (options.voice) body.voice = options.voice
  if (options.context) body.context = options.context
  if (options.analyticsDistinctId) body.analytics_distinct_id = options.analyticsDistinctId
  if (options.analyticsReplayUrl) body.analytics_replay_url = options.analyticsReplayUrl
  const response = await fetch(`${base}/widget/session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': publishableKey,
    },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const data: WidgetError = await response.json().catch(() => ({
      error: 'unknown',
      message: 'Unable to connect.',
    }))
    throw new WidgetAPIError(data.error, data.message)
  }

  return response.json()
}

// ---------------------------------------------------------------------------
// Website text chat
// ---------------------------------------------------------------------------

const CHANNELS: readonly WidgetChannels[] = ['voice', 'text', 'both']

/** Credentials for one open chat, as POST /widget/chat returned them. */
export interface ChatCredentials {
  chatId: string
  chatToken: string
}

export interface StartChatOptions {
  context?: string
  language?: string
  variables?: Record<string, unknown>
  turnstileToken?: string
}

/**
 * fetch() that turns every failure into a WidgetAPIError: a network failure
 * is `network_error`, an error status carries the API's {error, message}.
 */
async function requestJSON<T>(url: string, init: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch {
    throw new WidgetAPIError('network_error', "Couldn't reach the server.")
  }
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as Partial<WidgetError> | null
    throw new WidgetAPIError(
      typeof data?.error === 'string' ? data.error : 'unknown',
      typeof data?.message === 'string' ? data.message : 'Something went wrong.',
    )
  }
  return response.json() as Promise<T>
}

function chatHeaders(publishableKey: string, chatToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-API-Key': publishableKey,
  }
  if (chatToken) headers.Authorization = `Bearer ${chatToken}`
  return headers
}

function chatMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((m): m is ChatMessage =>
      !!m && typeof m === 'object' &&
      (m.role === 'agent' || m.role === 'visitor') && typeof m.text === 'string')
    .map((m) => ({ role: m.role, text: m.text }))
}

/** Which channels the key offers, and the Turnstile site key when chats need one. */
export async function getWidgetConfig(publishableKey: string, apiBase?: string): Promise<WidgetConfig> {
  const base = apiBase || DEFAULT_API_BASE
  const data = await requestJSON<Partial<WidgetConfig>>(`${base}/widget/config`, {
    method: 'GET',
    headers: { 'X-API-Key': publishableKey },
  })
  return {
    channels: CHANNELS.includes(data.channels as WidgetChannels) ? (data.channels as WidgetChannels) : 'voice',
    turnstile_site_key: typeof data.turnstile_site_key === 'string' && data.turnstile_site_key ? data.turnstile_site_key : null,
  }
}

export async function startChat(
  publishableKey: string,
  apiBase?: string,
  options: StartChatOptions = {},
): Promise<StartChatResponse> {
  const base = apiBase || DEFAULT_API_BASE
  const body: Record<string, unknown> = {}
  if (options.context) body.context = options.context
  if (options.language) body.language = options.language
  if (options.variables) body.variables = options.variables
  if (options.turnstileToken) body.turnstile_token = options.turnstileToken
  const data = await requestJSON<StartChatResponse>(`${base}/widget/chat`, {
    method: 'POST',
    headers: chatHeaders(publishableKey),
    body: JSON.stringify(body),
  })
  return { ...data, messages: chatMessages(data.messages), ended: !!data.ended, end_reason: data.end_reason ?? null }
}

export async function sendChatMessage(
  publishableKey: string,
  apiBase: string | undefined,
  chat: ChatCredentials,
  text: string,
): Promise<ChatReplyResponse> {
  const base = apiBase || DEFAULT_API_BASE
  const data = await requestJSON<ChatReplyResponse>(
    `${base}/widget/chat/${encodeURIComponent(chat.chatId)}/messages`,
    {
      method: 'POST',
      headers: chatHeaders(publishableKey, chat.chatToken),
      body: JSON.stringify({ text }),
    },
  )
  return { ...data, messages: chatMessages(data.messages), ended: !!data.ended, end_reason: data.end_reason ?? null }
}

export async function getChatMessages(
  publishableKey: string,
  apiBase: string | undefined,
  chat: ChatCredentials,
): Promise<ChatTranscriptResponse> {
  const base = apiBase || DEFAULT_API_BASE
  const data = await requestJSON<ChatTranscriptResponse>(
    `${base}/widget/chat/${encodeURIComponent(chat.chatId)}/messages`,
    { method: 'GET', headers: chatHeaders(publishableKey, chat.chatToken) },
  )
  return { ...data, messages: chatMessages(data.messages), ended: !!data.ended, end_reason: data.end_reason ?? null }
}

export async function endChat(
  publishableKey: string,
  apiBase: string | undefined,
  chat: ChatCredentials,
): Promise<ChatEndResponse> {
  const base = apiBase || DEFAULT_API_BASE
  return requestJSON<ChatEndResponse>(`${base}/widget/chat/${encodeURIComponent(chat.chatId)}/end`, {
    method: 'POST',
    headers: chatHeaders(publishableKey, chat.chatToken),
    body: '{}',
    // Let the request finish if the visitor closes the chat and leaves the page.
    keepalive: true,
  })
}
