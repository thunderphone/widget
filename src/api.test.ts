import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  createWidgetSession,
  endChat,
  getChatMessages,
  getWidgetConfig,
  sendChatMessage,
  startChat,
  WidgetAPIError,
} from './api'

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

beforeEach(() => {
  mockFetch.mockReset()
})

describe('createWidgetSession', () => {
  it('sends correct request to default API base', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ call_id: 1, token: 'tok', room_name: 'room', server_url: 'wss://lk', agent_name: 'Agent' }),
    })

    await createWidgetSession('pk_live_abc')

    expect(mockFetch).toHaveBeenCalledWith('https://api.thunderphone.com/v1/widget/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'pk_live_abc' },
      body: JSON.stringify({}),
    })
  })

  it('uses custom apiBase when provided', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ call_id: 1, token: 'tok', room_name: 'room', server_url: 'wss://lk', agent_name: 'Agent' }),
    })

    await createWidgetSession('pk_live_abc', 'https://custom.api/v1')

    expect(mockFetch).toHaveBeenCalledWith('https://custom.api/v1/widget/session', expect.anything())
  })

  it('sends language override when provided', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ call_id: 1, token: 'tok', room_name: 'room', server_url: 'wss://lk', agent_name: 'Agent' }),
    })

    await createWidgetSession('pk_live_abc', undefined, { language: 'es-ES' })

    expect(mockFetch).toHaveBeenCalledWith('https://api.thunderphone.com/v1/widget/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'pk_live_abc' },
      body: JSON.stringify({ language: 'es-ES' }),
    })
  })

  it('sends voice and context overrides when provided', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ call_id: 1, token: 'tok', room_name: 'room', server_url: 'wss://lk', agent_name: 'Agent' }),
    })

    await createWidgetSession('pk_live_abc', undefined, {
      language: 'fr-FR',
      voice: 'maria',
      context: 'ThunderPhone site context',
    })

    expect(mockFetch).toHaveBeenCalledWith('https://api.thunderphone.com/v1/widget/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'pk_live_abc' },
      body: JSON.stringify({
        language: 'fr-FR',
        voice: 'maria',
        context: 'ThunderPhone site context',
      }),
    })
  })

  it('forwards analytics identifiers when provided', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ call_id: 1, token: 'tok', room_name: 'room', server_url: 'wss://lk', agent_name: 'Agent' }),
    })

    await createWidgetSession('pk_live_abc', undefined, {
      analyticsDistinctId: 'ph-abc123',
      analyticsReplayUrl: 'https://replay.example/1/session/42',
    })

    expect(mockFetch).toHaveBeenCalledWith('https://api.thunderphone.com/v1/widget/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'pk_live_abc' },
      body: JSON.stringify({
        analytics_distinct_id: 'ph-abc123',
        analytics_replay_url: 'https://replay.example/1/session/42',
      }),
    })
  })

  it('returns session response on success', async () => {
    const session = { call_id: 99, token: 'mytoken', room_name: 'room-99', server_url: 'wss://lk', agent_name: 'TestAgent' }
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(session) })

    const result = await createWidgetSession('pk_live_abc')
    expect(result).toEqual(session)
  })

  it('throws WidgetAPIError with server error details', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: 'domain_not_allowed', message: 'Origin not allowed.' }),
    })

    await expect(createWidgetSession('pk_live_abc')).rejects.toThrow(WidgetAPIError)
    await expect(createWidgetSession('pk_live_abc')).rejects.toMatchObject({
      code: 'domain_not_allowed',
      message: 'Origin not allowed.',
    })
  })

  it('throws generic error when response body is not JSON', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      json: () => Promise.reject(new Error('not json')),
    })

    await expect(createWidgetSession('pk_live_abc')).rejects.toThrow(WidgetAPIError)
    await expect(createWidgetSession('pk_live_abc')).rejects.toMatchObject({
      code: 'unknown',
      message: 'Unable to connect.',
    })
  })
})

const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) })
const fail = (status: number, body: unknown) => ({ ok: false, status, json: () => Promise.resolve(body) })
const chat = { chatId: 'c_1', chatToken: 'ct_secret' }

describe('getWidgetConfig', () => {
  it('GETs the config with the publishable key', async () => {
    mockFetch.mockResolvedValue(ok({ channels: 'both', turnstile_site_key: '0xSITE' }))
    const config = await getWidgetConfig('pk_live_abc')
    expect(mockFetch).toHaveBeenCalledWith('https://api.thunderphone.com/v1/widget/config', {
      method: 'GET',
      headers: { 'X-API-Key': 'pk_live_abc' },
    })
    expect(config).toEqual({ channels: 'both', turnstile_site_key: '0xSITE' })
  })

  it('treats an unknown channels value as voice and a missing site key as null', async () => {
    mockFetch.mockResolvedValue(ok({ channels: 'sms' }))
    expect(await getWidgetConfig('pk_live_abc', 'https://custom.api/v1')).toEqual({
      channels: 'voice',
      turnstile_site_key: null,
    })
    expect(mockFetch).toHaveBeenCalledWith('https://custom.api/v1/widget/config', expect.anything())
  })

  it('throws the API error code', async () => {
    mockFetch.mockResolvedValue(fail(403, { error: 'domain_not_allowed', message: 'Origin not allowed.' }))
    await expect(getWidgetConfig('pk_live_abc')).rejects.toMatchObject({
      code: 'domain_not_allowed',
      message: 'Origin not allowed.',
    })
  })
})

describe('startChat', () => {
  it('POSTs context, language, variables and the Turnstile token', async () => {
    mockFetch.mockResolvedValue(ok({
      chat_id: 'c_1', chat_token: 'ct', messages: [{ role: 'agent', text: 'Hi!' }], ended: false, end_reason: null,
    }))
    const res = await startChat('pk_live_abc', undefined, {
      context: 'Pricing page',
      language: 'es',
      variables: { plan: 'pro' },
      turnstileToken: 'ts_tok',
    })
    expect(mockFetch).toHaveBeenCalledWith('https://api.thunderphone.com/v1/widget/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'pk_live_abc' },
      body: JSON.stringify({ context: 'Pricing page', language: 'es', variables: { plan: 'pro' }, turnstile_token: 'ts_tok' }),
    })
    expect(res).toEqual({ chat_id: 'c_1', chat_token: 'ct', messages: [{ role: 'agent', text: 'Hi!' }], ended: false, end_reason: null })
  })

  it('sends an empty body when there are no options', async () => {
    mockFetch.mockResolvedValue(ok({ chat_id: 'c_1', chat_token: 'ct', messages: [], ended: false, end_reason: null }))
    await startChat('pk_live_abc')
    expect(mockFetch.mock.calls[0][1].body).toBe('{}')
  })

  it.each([
    [403, 'turnstile_failed'],
    [400, 'turnstile_required'],
    [403, 'chat_unavailable'],
    [429, 'too_many_chats'],
  ])('maps a %i %s to WidgetAPIError', async (status, code) => {
    mockFetch.mockResolvedValue(fail(status, { error: code, message: 'nope' }))
    await expect(startChat('pk_live_abc')).rejects.toMatchObject({ name: 'WidgetAPIError', code, message: 'nope' })
  })

  it('maps a network failure to network_error', async () => {
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(startChat('pk_live_abc')).rejects.toMatchObject({ code: 'network_error' })
  })

  it('maps a non-JSON error body to unknown', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 502, json: () => Promise.reject(new Error('html')) })
    await expect(startChat('pk_live_abc')).rejects.toMatchObject({ code: 'unknown', message: 'Something went wrong.' })
  })
})

describe('sendChatMessage', () => {
  it('POSTs the text with the chat token', async () => {
    mockFetch.mockResolvedValue(ok({ chat_id: 'c_1', messages: [{ role: 'agent', text: 'Sure.' }], ended: false, end_reason: null }))
    const res = await sendChatMessage('pk_live_abc', undefined, chat, 'Hello')
    expect(mockFetch).toHaveBeenCalledWith('https://api.thunderphone.com/v1/widget/chat/c_1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'pk_live_abc', Authorization: 'Bearer ct_secret' },
      body: JSON.stringify({ text: 'Hello' }),
    })
    expect(res.messages).toEqual([{ role: 'agent', text: 'Sure.' }])
    expect(res.ended).toBe(false)
  })

  it('passes ended and end_reason through', async () => {
    mockFetch.mockResolvedValue(ok({ chat_id: 'c_1', messages: [{ role: 'agent', text: 'Bye!' }], ended: true, end_reason: 'agent_ended' }))
    const res = await sendChatMessage('pk_live_abc', undefined, chat, 'Bye')
    expect(res).toMatchObject({ ended: true, end_reason: 'agent_ended' })
  })

  it.each([
    [401, 'invalid_chat_token'],
    [404, 'chat_not_found'],
    [409, 'chat_ended'],
    [400, 'message_too_long'],
    [429, 'rate_limited'],
  ])('maps a %i %s to WidgetAPIError', async (status, code) => {
    mockFetch.mockResolvedValue(fail(status, { error: code, message: 'x' }))
    await expect(sendChatMessage('pk_live_abc', undefined, chat, 'Hi')).rejects.toMatchObject({ code })
  })
})

describe('getChatMessages', () => {
  it('GETs the transcript with the chat token', async () => {
    const transcript = {
      chat_id: 'c_1',
      messages: [{ role: 'agent', text: 'Hi!' }, { role: 'visitor', text: 'Hello' }, { role: 'system', text: 'dropped' }],
      ended: false,
      end_reason: null,
    }
    mockFetch.mockResolvedValue(ok(transcript))
    const res = await getChatMessages('pk_live_abc', 'https://custom.api/v1', chat)
    expect(mockFetch).toHaveBeenCalledWith('https://custom.api/v1/widget/chat/c_1/messages', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'pk_live_abc', Authorization: 'Bearer ct_secret' },
    })
    expect(res.messages).toEqual([{ role: 'agent', text: 'Hi!' }, { role: 'visitor', text: 'Hello' }])
  })
})

describe('endChat', () => {
  it('POSTs to /end with the chat token, keepalive', async () => {
    mockFetch.mockResolvedValue(ok({ ended: true }))
    expect(await endChat('pk_live_abc', undefined, chat)).toEqual({ ended: true })
    expect(mockFetch).toHaveBeenCalledWith('https://api.thunderphone.com/v1/widget/chat/c_1/end', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'pk_live_abc', Authorization: 'Bearer ct_secret' },
      body: '{}',
      keepalive: true,
    })
  })

  it('throws WidgetAPIError on failure', async () => {
    mockFetch.mockResolvedValue(fail(404, { error: 'chat_not_found', message: 'x' }))
    await expect(endChat('pk_live_abc', undefined, chat)).rejects.toBeInstanceOf(WidgetAPIError)
  })
})
