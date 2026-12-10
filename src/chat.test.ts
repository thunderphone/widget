// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ChatController,
  TURNSTILE_FAILED_MESSAGE,
  chatStorageKey,
  clearStoredChat,
  effectiveChannels,
  loadStoredChat,
  saveStoredChat,
} from './chat'
import { TURNSTILE_SCRIPT_URL, resetTurnstileForTests } from './turnstile'
import { apiError, call, mockApi, requests } from './test/fetchMock'
import type { WidgetChannels } from './types'

const PK = 'pk_live_abc'
const STORE = chatStorageKey(PK)

const config = (channels: WidgetChannels = 'both', turnstile_site_key: string | null = null) =>
  () => ({ body: { channels, turnstile_site_key } })
const started = (messages = [{ role: 'agent', text: 'Hi! How can I help?' }]) =>
  () => ({ status: 201, body: { chat_id: 'c_1', chat_token: 'ct_1', messages, ended: false, end_reason: null } })
const reply = (text: string, ended = false, end_reason: string | null = null) =>
  () => ({ body: { chat_id: 'c_1', messages: [{ role: 'agent', text }], ended, end_reason } })

beforeEach(() => {
  sessionStorage.clear()
  document.head.innerHTML = ''
  delete window.turnstile
  resetTurnstileForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('effectiveChannels', () => {
  it.each<[WidgetChannels | null, WidgetChannels | undefined, WidgetChannels | null]>([
    [null, undefined, 'voice'],
    [null, 'text', 'voice'],
    [null, 'both', 'voice'],
    ['voice', undefined, 'voice'],
    ['voice', 'both', 'voice'],
    ['voice', 'text', null], // the prop can't turn text on, and voice was taken away
    ['text', undefined, 'text'],
    ['text', 'both', 'text'],
    ['text', 'text', 'text'],
    ['text', 'voice', null], // nothing in common: nothing to show
    ['both', undefined, 'both'],
    ['both', 'both', 'both'],
    ['both', 'voice', 'voice'],
    ['both', 'text', 'text'],
  ])('config %s narrowed by prop %s is %s', (cfg, prop, expected) => {
    expect(effectiveChannels(cfg, prop)).toBe(expected)
  })
})

describe('stored chat', () => {
  it('saves, loads and clears per publishable key', () => {
    saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
    expect(JSON.parse(sessionStorage.getItem(STORE)!)).toEqual({ chat_id: 'c_1', chat_token: 'ct_1' })
    expect(loadStoredChat(PK)).toEqual({ chatId: 'c_1', chatToken: 'ct_1' })
    expect(loadStoredChat('pk_live_other')).toBeNull()
    clearStoredChat(PK)
    expect(loadStoredChat(PK)).toBeNull()
  })

  it('ignores garbage', () => {
    sessionStorage.setItem(STORE, '{not json')
    expect(loadStoredChat(PK)).toBeNull()
    sessionStorage.setItem(STORE, JSON.stringify({ chat_id: 1 }))
    expect(loadStoredChat(PK)).toBeNull()
  })
})

describe('ChatController init', () => {
  it('is unavailable (voice only) when the config request fails', async () => {
    const fetch = mockApi({ 'GET /widget/config': () => new TypeError('Failed to fetch') })
    const c = new ChatController({ publishableKey: PK })
    await c.init()
    expect(c.getSnapshot()).toMatchObject({ configLoaded: true, config: null, status: 'idle' })
    expect(c.available).toBe(false)
    await c.start()
    expect(requests(fetch)).toEqual(['GET /widget/config'])
  })

  it('respects the channels option', async () => {
    mockApi({ 'GET /widget/config': config('both') })
    const c = new ChatController({ publishableKey: PK, channels: 'voice' })
    await c.init()
    expect(c.available).toBe(false)
  })

  it('restores an open chat from sessionStorage', async () => {
    saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
    const fetch = mockApi({
      'GET /widget/config': config(),
      'GET /widget/chat/c_1/messages': () => ({
        body: { chat_id: 'c_1', messages: [{ role: 'visitor', text: 'Yo' }, { role: 'agent', text: 'Hi' }], ended: false, end_reason: null },
      }),
    })
    const c = new ChatController({ publishableKey: PK })
    await c.init()
    expect(c.getSnapshot()).toMatchObject({
      status: 'open',
      chatId: 'c_1',
      messages: [{ role: 'visitor', text: 'Yo' }, { role: 'agent', text: 'Hi' }],
    })
    expect(call(fetch, 1).headers.Authorization).toBe('Bearer ct_1')
  })

  describe('reloaded while the reply was in flight', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())
    const transcript = (...texts: [string, string][]) => ({
      body: { chat_id: 'c_1', messages: texts.map(([role, text]) => ({ role, text })), ended: false, end_reason: null },
    })

    it('shows typing and fetches again until the reply is there', async () => {
      saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
      let gets = 0
      const fetch = mockApi({
        'GET /widget/config': config(),
        'GET /widget/chat/c_1/messages': () => (++gets < 3
          ? transcript(['agent', 'Hi'], ['visitor', 'Open Sunday?'])
          : transcript(['agent', 'Hi'], ['visitor', 'Open Sunday?'], ['agent', 'No, closed Sundays.'])),
      })
      const c = new ChatController({ publishableKey: PK })
      await c.init()
      expect(c.getSnapshot().status).toBe('sending')
      await vi.advanceTimersByTimeAsync(3_000)
      expect(c.getSnapshot().status).toBe('sending') // still no reply after 3 s
      await vi.advanceTimersByTimeAsync(10_000)
      expect(c.getSnapshot()).toMatchObject({ status: 'open' })
      expect(c.getSnapshot().messages.slice(-1)[0]).toEqual({ role: 'agent', text: 'No, closed Sundays.' })
      expect(requests(fetch).filter((r) => r.startsWith('GET /widget/chat'))).toHaveLength(3)
    })

    it('gives up after the last refetch and lets the visitor type', async () => {
      saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
      const fetch = mockApi({
        'GET /widget/config': config(),
        'GET /widget/chat/c_1/messages': () => transcript(['visitor', 'Hello?']),
      })
      const c = new ChatController({ publishableKey: PK })
      await c.init()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(c.getSnapshot().status).toBe('open')
      expect(requests(fetch).filter((r) => r.startsWith('GET /widget/chat'))).toHaveLength(3)
    })

    it('stops when the visitor closes the chat', async () => {
      saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
      const fetch = mockApi({
        'GET /widget/config': config(),
        'GET /widget/chat/c_1/messages': () => transcript(['visitor', 'Hello?']),
        'POST /widget/chat/c_1/end': () => ({ body: { ended: true } }),
      })
      const c = new ChatController({ publishableKey: PK })
      await c.init()
      c.end()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(requests(fetch).filter((r) => r.startsWith('GET /widget/chat'))).toHaveLength(1)
    })
  })

  it('clears a stored chat that has ended', async () => {
    saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
    mockApi({
      'GET /widget/config': config(),
      'GET /widget/chat/c_1/messages': () => ({ body: { chat_id: 'c_1', messages: [], ended: true, end_reason: 'idle' } }),
    })
    const c = new ChatController({ publishableKey: PK })
    await c.init()
    expect(c.getSnapshot().status).toBe('idle')
    expect(sessionStorage.getItem(STORE)).toBeNull()
  })

  it.each(['chat_not_found', 'invalid_chat_token', 'chat_ended'])('clears a stored chat on %s', async (code) => {
    saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
    mockApi({
      'GET /widget/config': config(),
      'GET /widget/chat/c_1/messages': () => apiError(code === 'chat_not_found' ? 404 : 401, code),
    })
    const c = new ChatController({ publishableKey: PK })
    await c.init()
    expect(c.getSnapshot().status).toBe('idle')
    expect(sessionStorage.getItem(STORE)).toBeNull()
  })

  it('keeps a stored chat when the reload fails for another reason', async () => {
    saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
    mockApi({ 'GET /widget/config': config(), 'GET /widget/chat/c_1/messages': () => new TypeError('offline') })
    const c = new ChatController({ publishableKey: PK })
    await c.init()
    expect(c.getSnapshot().status).toBe('idle')
    expect(sessionStorage.getItem(STORE)).not.toBeNull()
  })

  it("doesn't restore when the key no longer offers text", async () => {
    saveStoredChat(PK, { chatId: 'c_1', chatToken: 'ct_1' })
    const fetch = mockApi({ 'GET /widget/config': config('voice') })
    const c = new ChatController({ publishableKey: PK })
    await c.init()
    expect(requests(fetch)).toEqual(['GET /widget/config'])
  })
})

describe('ChatController chat flow', () => {
  async function openChat(routes: Parameters<typeof mockApi>[0] = {}, opts = {}) {
    const fetch = mockApi({ 'GET /widget/config': config(), 'POST /widget/chat': started(), ...routes })
    const c = new ChatController({ publishableKey: PK, ...opts })
    await c.init()
    await c.start()
    return { c, fetch }
  }

  it('starts a chat with context and language and stores it', async () => {
    const { c, fetch } = await openChat({}, { context: 'Pricing page', language: 'es' })
    expect(call(fetch, 1).body).toEqual({ context: 'Pricing page', language: 'es' })
    expect(c.getSnapshot()).toMatchObject({ status: 'open', chatId: 'c_1', messages: [{ role: 'agent', text: 'Hi! How can I help?' }] })
    expect(loadStoredChat(PK)).toEqual({ chatId: 'c_1', chatToken: 'ct_1' })
  })

  it('sends a message and appends the reply', async () => {
    const { c, fetch } = await openChat({ 'POST /widget/chat/c_1/messages': reply('We open at 9.') })
    const sending = c.sendMessage('  When do you open?  ')
    expect(c.getSnapshot().status).toBe('sending')
    await sending
    expect(call(fetch, 2).body).toEqual({ text: 'When do you open?' })
    expect(c.getSnapshot()).toMatchObject({
      status: 'open',
      messages: [
        { role: 'agent', text: 'Hi! How can I help?' },
        { role: 'visitor', text: 'When do you open?' },
        { role: 'agent', text: 'We open at 9.' },
      ],
    })
  })

  it('ignores empty and over-long messages without a request', async () => {
    const { c, fetch } = await openChat()
    await c.sendMessage('   ')
    await c.sendMessage('x'.repeat(1001))
    expect(requests(fetch)).toEqual(['GET /widget/config', 'POST /widget/chat'])
    expect(c.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'message_too_long', canRetry: false })
  })

  it('ends when the reply says ended, and clears storage', async () => {
    const { c } = await openChat({ 'POST /widget/chat/c_1/messages': reply('Goodbye!', true, 'agent_ended') })
    await c.sendMessage('Thanks, bye')
    expect(c.getSnapshot()).toMatchObject({ status: 'ended', endReason: 'agent_ended', chatId: null })
    expect(c.getSnapshot().messages.slice(-1)[0]).toEqual({ role: 'agent', text: 'Goodbye!' })
    expect(sessionStorage.getItem(STORE)).toBeNull()
  })

  it.each([
    'chat_ended',
    'chat_not_found',
    'invalid_chat_token',
    'agent_widget_off',
    'chat_unavailable',
    'insufficient_balance',
    'spending_limit_reached',
  ])('treats %s as ended', async (code) => {
    const { c } = await openChat({ 'POST /widget/chat/c_1/messages': () => apiError(409, code) })
    await c.sendMessage('Hello?')
    expect(c.getSnapshot()).toMatchObject({ status: 'ended', error: undefined })
    expect(sessionStorage.getItem(STORE)).toBeNull()
  })

  it('shows an error on failure and retries the same message once', async () => {
    let calls = 0
    const onError = vi.fn()
    const { c, fetch } = await openChat({
      'POST /widget/chat/c_1/messages': () => (++calls === 1 ? apiError(429, 'rate_limited') : reply('Sure.')()),
    }, { onError })
    await c.sendMessage('Hi')
    expect(c.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'rate_limited', canRetry: true })
    expect(c.getSnapshot().error).toMatch(/Wait a moment/)
    expect(onError).toHaveBeenCalledWith({ error: 'rate_limited', message: c.getSnapshot().error })
    await c.retry()
    expect(requests(fetch).filter((r) => r.startsWith('POST /widget/chat/c_1'))).toHaveLength(2)
    expect(c.getSnapshot()).toMatchObject({
      status: 'open',
      messages: [
        { role: 'agent', text: 'Hi! How can I help?' },
        { role: 'visitor', text: 'Hi' },
        { role: 'agent', text: 'Sure.' },
      ],
    })
  })

  it('drops an unsent message when the visitor sends a new one instead of retrying', async () => {
    let calls = 0
    const { c } = await openChat({
      'POST /widget/chat/c_1/messages': () => (++calls === 1 ? new TypeError('offline') : reply('OK.')()),
    })
    await c.sendMessage('first')
    expect(c.getSnapshot().errorCode).toBe('network_error')
    await c.sendMessage('second')
    expect(c.getSnapshot().messages.map((m) => m.text)).toEqual(['Hi! How can I help?', 'second', 'OK.'])
  })

  it('end() posts /end, clears storage and goes idle', async () => {
    const { c, fetch } = await openChat({ 'POST /widget/chat/c_1/end': () => ({ body: { ended: true } }) })
    c.end()
    expect(c.getSnapshot()).toMatchObject({ status: 'idle', messages: [], chatId: null })
    expect(sessionStorage.getItem(STORE)).toBeNull()
    expect(requests(fetch)).toContain('POST /widget/chat/c_1/end')
  })

  it('ends a chat that finishes starting after the visitor closed it', async () => {
    let resolveStart: (v: unknown) => void = () => {}
    const fetch = mockApi({
      'GET /widget/config': config(),
      'POST /widget/chat': () => new Promise((r) => { resolveStart = r }) as never,
      'POST /widget/chat/c_1/end': () => ({ body: { ended: true } }),
    })
    const c = new ChatController({ publishableKey: PK })
    await c.init()
    const starting = c.start()
    await Promise.resolve()
    c.end()
    resolveStart(started()())
    await starting
    expect(c.getSnapshot().status).toBe('idle')
    expect(requests(fetch)).toContain('POST /widget/chat/c_1/end')
    expect(sessionStorage.getItem(STORE)).toBeNull()
  })

  it('a start failure can be retried', async () => {
    let calls = 0
    const { c } = await openChat({
      'POST /widget/chat': () => (++calls === 1 ? apiError(429, 'too_many_chats') : started()()),
    })
    expect(c.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'too_many_chats', canRetry: true, chatId: null })
    await c.retry()
    expect(c.getSnapshot()).toMatchObject({ status: 'open', chatId: 'c_1' })
  })
})

describe('Turnstile', () => {
  const scripts = () => Array.from(document.querySelectorAll('script')).map((s) => s.src)

  it('never loads the Cloudflare script without a site key', async () => {
    mockApi({ 'GET /widget/config': config('both', null), 'POST /widget/chat': started() })
    const c = new ChatController({ publishableKey: PK })
    await c.init()
    await c.start()
    expect(c.getSnapshot().status).toBe('open')
    expect(scripts()).toEqual([])
  })

  it('loads the script once and sends the token with the start', async () => {
    const fetch = mockApi({ 'GET /widget/config': config('both', '0xSITE'), 'POST /widget/chat': started() })
    const render = vi.fn((_el: HTMLElement, opts: { sitekey: string; callback: (t: string) => void }) => {
      setTimeout(() => opts.callback(`tok-for-${opts.sitekey}`), 0)
      return 'w1'
    })
    const remove = vi.fn()
    const container = document.createElement('div')
    const c = new ChatController({ publishableKey: PK, getTurnstileContainer: () => container })
    await c.init()
    const starting = c.start()
    await Promise.resolve()
    expect(scripts()).toEqual([TURNSTILE_SCRIPT_URL])
    window.turnstile = { render, remove }
    document.querySelector('script')!.dispatchEvent(new Event('load'))
    await starting
    expect(render.mock.calls[0][0]).toBe(container)
    expect(remove).toHaveBeenCalledWith('w1')
    expect(call(fetch, 1).body).toEqual({ turnstile_token: 'tok-for-0xSITE' })
    expect(c.getSnapshot().status).toBe('open')

    // A new chat reuses the loaded script.
    c.end()
    mockApi({ 'GET /widget/config': config('both', '0xSITE'), 'POST /widget/chat': started(), 'POST /widget/chat/c_1/end': () => ({ body: {} }) })
    await c.start()
    expect(scripts()).toHaveLength(1)
    expect(render).toHaveBeenCalledTimes(2)
  })

  it('shows the verify message when Turnstile errors', async () => {
    mockApi({ 'GET /widget/config': config('both', '0xSITE') })
    window.turnstile = {
      render: (_el: HTMLElement, opts: Record<string, unknown>) => {
        setTimeout(() => (opts['error-callback'] as () => void)(), 0)
        return 'w1'
      },
      remove: vi.fn(),
    }
    const c = new ChatController({ publishableKey: PK, getTurnstileContainer: () => document.createElement('div') })
    await c.init()
    await c.start()
    expect(c.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'turnstile_failed', error: TURNSTILE_FAILED_MESSAGE, canRetry: true })
  })

  it('shows the verify message when the API rejects the token', async () => {
    mockApi({ 'GET /widget/config': config('both', '0xSITE'), 'POST /widget/chat': () => apiError(403, 'turnstile_failed', 'Verification failed.') })
    window.turnstile = { render: (_el: HTMLElement, opts: Record<string, unknown>) => { (opts.callback as (t: string) => void)('t'); return 'w1' }, remove: vi.fn() }
    const c = new ChatController({ publishableKey: PK, getTurnstileContainer: () => document.createElement('div') })
    await c.init()
    await c.start()
    expect(c.getSnapshot().error).toBe(TURNSTILE_FAILED_MESSAGE)
  })
})
