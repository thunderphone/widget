// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useThunderPhoneChat, type UseThunderPhoneChatOptions, type UseThunderPhoneChatReturn } from './useThunderPhoneChat'
import { ThunderPhoneWidget } from './ThunderPhoneWidget'
import { chatStorageKey } from './chat'
import { resetTurnstileForTests } from './turnstile'
import { call, mockApi, requests } from './test/fetchMock'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const PK = 'pk_live_abc'
let root: Root | null = null
let host: HTMLElement

beforeEach(() => {
  sessionStorage.clear()
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  delete window.turnstile
  resetTurnstileForTests()
  host = document.createElement('div')
  document.body.appendChild(host)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
})

/** Let pending fetch promises settle inside act(). */
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

function renderHook(opts: UseThunderPhoneChatOptions) {
  const result: { current: UseThunderPhoneChatReturn } = { current: undefined as never }
  function Probe() {
    result.current = useThunderPhoneChat(opts)
    return <>{result.current.turnstile}</>
  }
  root = createRoot(host)
  act(() => root!.render(<Probe />))
  return result
}

describe('useThunderPhoneChat', () => {
  it('loads the config once and runs a start / send flow', async () => {
    const fetch = mockApi({
      'GET /widget/config': () => ({ body: { channels: 'both', turnstile_site_key: null } }),
      'POST /widget/chat': () => ({
        status: 201,
        body: { chat_id: 'c_9', chat_token: 'ct_9', messages: [{ role: 'agent', text: 'Hello!' }], ended: false, end_reason: null },
      }),
      'POST /widget/chat/c_9/messages': () => ({
        body: { chat_id: 'c_9', messages: [{ role: 'agent', text: 'We ship worldwide.' }], ended: false, end_reason: null },
      }),
    })
    const chat = renderHook({ publishableKey: PK, context: 'Shipping page', language: 'en' })
    expect(chat.current).toMatchObject({ available: false, channels: 'voice', status: 'idle' })
    await flush()
    expect(chat.current).toMatchObject({ available: true, channels: 'both', configLoaded: true, turnstile: null })

    await act(() => chat.current.start())
    expect(call(fetch, 1).body).toEqual({ context: 'Shipping page', language: 'en' })
    expect(chat.current).toMatchObject({ status: 'open', chatId: 'c_9', messages: [{ role: 'agent', text: 'Hello!' }] })
    expect(JSON.parse(sessionStorage.getItem(chatStorageKey(PK))!)).toEqual({ chat_id: 'c_9', chat_token: 'ct_9' })

    let sending!: Promise<void>
    act(() => { sending = chat.current.sendMessage('Do you ship abroad?') })
    expect(chat.current.status).toBe('sending')
    expect(chat.current.messages.slice(-1)[0]).toEqual({ role: 'visitor', text: 'Do you ship abroad?' })
    await act(() => sending)
    expect(chat.current.status).toBe('open')
    expect(chat.current.messages.map((m) => m.text)).toEqual(['Hello!', 'Do you ship abroad?', 'We ship worldwide.'])
    expect(requests(fetch).filter((r) => r === 'GET /widget/config')).toHaveLength(1)
  })

  it('narrows the key\'s channels with the channels option', async () => {
    mockApi({ 'GET /widget/config': () => ({ body: { channels: 'both', turnstile_site_key: null } }) })
    const chat = renderHook({ publishableKey: PK, channels: 'text' })
    await flush()
    expect(chat.current).toMatchObject({ available: true, channels: 'text' })
  })

  it('renders a Turnstile container only when the key has a site key', async () => {
    mockApi({ 'GET /widget/config': () => ({ body: { channels: 'text', turnstile_site_key: '0xSITE' } }) })
    renderHook({ publishableKey: PK })
    await flush()
    expect(host.querySelector('.tp-turnstile')).not.toBeNull()
    expect(document.querySelector('script')).toBeNull() // loaded only when a chat starts
  })
})

describe('ThunderPhoneWidget channels', () => {
  function renderWidget(props: Partial<Parameters<typeof ThunderPhoneWidget>[0]> = {}) {
    root = createRoot(host)
    act(() => root!.render(<ThunderPhoneWidget publishableKey={PK} {...props} />))
  }
  const buttons = () => Array.from(host.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') ?? b.textContent)

  it('stays the voice bar when the config request fails', async () => {
    mockApi({ 'GET /widget/config': () => new TypeError('Failed to fetch') })
    renderWidget()
    await flush()
    expect(buttons()).toEqual(['Start call'])
  })

  it('offers "Type instead" next to the call button for both, and opens the chat', async () => {
    mockApi({
      'GET /widget/config': () => ({ body: { channels: 'both', turnstile_site_key: null } }),
      'POST /widget/chat': () => ({ status: 201, body: { chat_id: 'c_1', chat_token: 'ct', messages: [{ role: 'agent', text: 'Hi there' }], ended: false, end_reason: null } }),
      'POST /widget/chat/c_1/end': () => ({ body: { ended: true } }),
    })
    renderWidget()
    await flush()
    expect(buttons()).toEqual(['Type instead', 'Start call'])
    const type = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Type instead')!
    act(() => type.click())
    await flush()
    expect(host.querySelector('.tp-chat__list')?.textContent).toContain('Hi there')
    expect(host.querySelector('.tp-chat__list')?.getAttribute('aria-live')).toBe('polite')
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Start call"]')!.disabled).toBe(true)
    expect(document.activeElement).toBe(host.querySelector('.tp-chat__input'))

    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Close chat"]')!.click())
    expect(host.querySelector('.tp-chat')).toBeNull()
    expect(document.activeElement?.textContent).toBe('Type instead')
  })

  it('a text-only key gets a "Start chat" button', async () => {
    mockApi({ 'GET /widget/config': () => ({ body: { channels: 'text', turnstile_site_key: null } }) })
    renderWidget()
    await flush()
    expect(buttons()).toEqual(['Start chat'])
    expect(host.querySelector('.tp-name')?.textContent).toBe('Chat assistant')
  })

  it("the channels prop can't turn text on", async () => {
    mockApi({ 'GET /widget/config': () => ({ body: { channels: 'voice', turnstile_site_key: null } }) })
    renderWidget({ channels: 'both' })
    await flush()
    expect(buttons()).toEqual(['Start call'])
  })

  it('renders nothing, with one warning, when the prop and the key share no channel', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockApi({ 'GET /widget/config': () => ({ body: { channels: 'text', turnstile_site_key: null } }) })
    renderWidget({ channels: 'voice' })
    await flush()
    act(() => root!.render(<ThunderPhoneWidget publishableKey={PK} channels="voice" title="Again" />))
    await flush()
    expect(host.innerHTML).toBe('')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toMatch(/channels="voice"/)
    warn.mockRestore()
  })

  it('text only: no voice waveform; an open chat says "Chatting"; Escape closes it', async () => {
    mockApi({
      'GET /widget/config': () => ({ body: { channels: 'both', turnstile_site_key: null } }),
      'POST /widget/chat': () => ({ status: 201, body: { chat_id: 'c_1', chat_token: 'ct', messages: [], ended: false, end_reason: null } }),
      'POST /widget/chat/c_1/end': () => ({ body: { ended: true } }),
    })
    renderWidget({ channels: 'text' })
    await flush()
    expect(host.querySelector('.tp-wave')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Start chat"]')!.click())
    await flush()
    expect(host.querySelector('.tp-name')?.textContent).toBe('Chat assistant')
    expect(host.querySelector('.tp-sub')?.textContent).toBe('Chatting')
    expect(host.querySelector('.tp-chat__title')?.textContent).toBe('Chat assistant')
    act(() => {
      host.querySelector('.tp-chat__input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('.tp-chat')).toBeNull()
    expect(host.querySelector('.tp-sub')?.textContent).toBe('Available now')
  })

  it('renders the first Turnstile challenge inside the chat panel', async () => {
    const fetch = mockApi({
      'GET /widget/config': () => ({ body: { channels: 'both', turnstile_site_key: '0xSITE' } }),
      'POST /widget/chat': () => ({ status: 201, body: { chat_id: 'c_1', chat_token: 'ct', messages: [], ended: false, end_reason: null } }),
    })
    // Already loaded, so nothing waits on the script: the fastest path.
    const containers: HTMLElement[] = []
    window.turnstile = {
      render: (el: HTMLElement, opts: Record<string, unknown>) => {
        containers.push(el)
        setTimeout(() => (opts.callback as (t: string) => void)('tok'), 0)
        return 'w1'
      },
      remove: vi.fn(),
    }
    renderWidget()
    await flush()
    const type = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Type instead')!
    act(() => type.click())
    for (let i = 0; i < 3; i++) await act(() => new Promise((r) => setTimeout(r, 30)))
    expect(containers).toHaveLength(1)
    expect(containers[0].classList.contains('tp-turnstile')).toBe(true)
    expect(host.querySelector('.tp-chat')!.contains(containers[0])).toBe(true)
    expect(call(fetch, 1).body).toEqual({ turnstile_token: 'tok' })
  })

  it('reopens a chat left open in this tab', async () => {
    sessionStorage.setItem(chatStorageKey(PK), JSON.stringify({ chat_id: 'c_1', chat_token: 'ct' }))
    mockApi({
      'GET /widget/config': () => ({ body: { channels: 'both', turnstile_site_key: null } }),
      'GET /widget/chat/c_1/messages': () => ({ body: { chat_id: 'c_1', messages: [{ role: 'visitor', text: 'Still there?' }], ended: false, end_reason: null } }),
    })
    renderWidget()
    await flush()
    expect(host.querySelector('.tp-chat__msg--visitor')?.textContent).toContain('Still there?')
  })
})
