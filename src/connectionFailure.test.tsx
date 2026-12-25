// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// LiveKit itself is out of the picture: capture what the hook hands the call.
interface CallProps {
  onAgentConnected: () => void
  onDisconnected: () => void
  onMicPublished: () => void
  onMicError: (err: unknown) => void
}
let callProps: CallProps | null = null
vi.mock('@livekit/components-react', () => ({ LiveKitRoom: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('./AudioHandler', () => ({ AudioHandler: (p: CallProps) => { callProps = p; connectHandlers.add(p.onAgentConnected).add(p.onDisconnected); return null } }))

import { ThunderPhoneWidget } from './ThunderPhoneWidget'
import { CALL_NOT_STARTED_MESSAGE, CONNECTION_FAILED_MESSAGE, CONNECT_TIMEOUT_MS } from './connection'
import { MIC_ISSUE_MESSAGES } from './micStatus'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let sessionReply: () => Promise<Response> | Response
const events: string[] = []
let channels = 'voice'
let connectHandlers = new Set<unknown>()
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const session = () => json({ call_id: 1, token: 't', room_name: 'r', server_url: 'wss://x', agent_name: 'Ava' })

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') ?? x.textContent) === name)!
  act(() => b.click())
  await flush()
}

beforeEach(async () => {
  vi.useFakeTimers()
  callProps = null
  events.length = 0
  channels = 'voice'
  connectHandlers = new Set()
  sessionReply = session
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    String(url).includes('/widget/session') ? sessionReply() : String(url).endsWith('/widget/chat')
        ? json({ chat_id: 'c', chat_token: 't', messages: [], ended: false, end_reason: null }, 201)
        : String(url).includes('/widget/chat/') ? json({ ended: true })
        : json({ channels, turnstile_site_key: null })))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  render()
  await flush()
})
/** Renders with new inline callbacks each time, as most pages do. */
function render() {
  act(() => root.render(
    <ThunderPhoneWidget
      publishableKey="pk"
      onConnect={() => events.push('connect')}
      onDisconnect={() => events.push('disconnect')}
      onError={(e) => events.push(`error:${e.error}`)}
      onConnectionFailed={(f) => events.push(f.error)}
    />,
  ))
}
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a call that never connects', () => {
  it('says so when the connection drops before the agent joins, and Try again starts over', async () => {
    await press('Start call')
    act(() => callProps!.onDisconnected())
    expect(host.textContent).toContain(CONNECTION_FAILED_MESSAGE)
    expect(host.textContent).toContain("Couldn't connect")
    expect(host.textContent).not.toContain('Available now')
    expect(events).toEqual(['connection_failed', 'disconnect'])

    await press('Try again')
    expect(host.textContent).not.toContain(CONNECTION_FAILED_MESSAGE)
    act(() => callProps!.onAgentConnected())
    await wait(CONNECT_TIMEOUT_MS * 2)
    expect(events).toEqual(['connection_failed', 'disconnect', 'connect'])
    expect(host.querySelector('[role=alert]')).toBeNull()
  })

  it('stops waiting after the time limit, without blaming the microphone', async () => {
    await press('Start call')
    act(() => callProps!.onMicError(new Error('publishing timed out')))
    await wait(CONNECT_TIMEOUT_MS - 1)
    expect(host.textContent).toContain('Connecting...')
    expect(host.textContent).not.toContain(MIC_ISSUE_MESSAGES.failed)
    await wait(1)
    expect(host.textContent).toContain(CONNECTION_FAILED_MESSAGE)
    expect(events).toEqual(['connection_failed', 'disconnect'])
  })

  it('ignores a session that arrives after the time limit', async () => {
    let reply!: (r: Response) => void
    sessionReply = () => new Promise<Response>((r) => { reply = r })
    await press('Start call')
    await wait(CONNECT_TIMEOUT_MS)
    reply(session())
    await flush()
    expect(callProps).toBeNull()
    expect(events).toEqual(['connection_failed', 'disconnect'])
  })

  it('does not bring the notice back after a chat', async () => {
    act(() => root.unmount())
    channels = 'both'
    root = createRoot(host)
    render()
    await flush()
    await press('Start call')
    act(() => callProps!.onDisconnected())
    expect(host.textContent).toContain(CONNECTION_FAILED_MESSAGE)
    await press('Type instead')
    expect(host.textContent).not.toContain(CONNECTION_FAILED_MESSAGE)
    await press('Close chat')
    expect(host.querySelector('.tp-type')).not.toBeNull()
    expect(host.textContent).not.toContain(CONNECTION_FAILED_MESSAGE)
    expect(host.textContent).toContain('Available now')
  })

  it('shows a plain message when the call could not be set up', async () => {
    sessionReply = () => json({ error: 'origin_not_allowed', message: 'Origin not in allow list' }, 403)
    await press('Start call')
    expect(host.textContent).toContain(CALL_NOT_STARTED_MESSAGE)
    expect(host.textContent).not.toContain('allow list')
    expect(events).toEqual(['error:origin_not_allowed'])
  })
})

describe('a call that connects', () => {
  it('ends as a normal hang-up', async () => {
    await press('Start call')
    act(() => callProps!.onAgentConnected())
    act(() => callProps!.onDisconnected())
    await wait(1500)
    expect(events).toEqual(['connect', 'disconnect'])
    expect(host.querySelector('[role=alert]')).toBeNull()
    expect(host.textContent).toContain('Available now')
  })

  it('keeps the same call handlers when the page re-renders with new callbacks', async () => {
    await press('Start call')
    const before = connectHandlers.size
    render()
    act(() => callProps!.onAgentConnected())
    render()
    render()
    expect(connectHandlers.size).toBe(before)
    expect(events).toEqual(['connect'])
  })

  it('is not cut off when the agent joins as the time limit runs out', async () => {
    await press('Start call')
    await act(async () => {
      callProps!.onAgentConnected() // not committed yet when the timer fires
      vi.advanceTimersByTime(CONNECT_TIMEOUT_MS)
    })
    expect(events).toEqual(['connect'])
    expect(host.textContent).not.toContain(CONNECTION_FAILED_MESSAGE)
  })

  it('redialling right after a hang-up is not reset to idle', async () => {
    await press('Start call')
    act(() => callProps!.onAgentConnected())
    act(() => callProps!.onDisconnected())
    await press('Start call')
    await wait(2000)
    expect(host.textContent).toContain('Connecting...')
  })

  it('shows a microphone the browser could not open throughout', async () => {
    await press('Start call')
    act(() => callProps!.onMicError(Object.assign(new Error('busy'), { name: 'NotReadableError' })))
    expect(host.textContent).toContain(MIC_ISSUE_MESSAGES.failed)
  })

  it('reports a mic that failed while connecting once the call is up', async () => {
    await press('Start call')
    act(() => callProps!.onMicError(new Error('publishing timed out')))
    act(() => callProps!.onAgentConnected())
    expect(host.textContent).toContain(MIC_ISSUE_MESSAGES.failed)
  })

  it('still shows a blocked microphone while connecting', async () => {
    await press('Start call')
    act(() => callProps!.onMicError(Object.assign(new Error('no'), { name: 'NotAllowedError' })))
    expect(host.textContent).toContain(MIC_ISSUE_MESSAGES.denied)
  })
})
