import { vi } from 'vitest'

type Reply = { status?: number; body?: unknown } | Error
type Handler = (init: RequestInit & { body?: string }) => Reply | Promise<Reply>

/**
 * A fetch stub routed by "METHOD path" (path after the API base), e.g.
 * `routes['POST /widget/chat'] = () => ({ body: {...} })`.
 */
export function mockApi(routes: Record<string, Handler>, base = 'https://api.thunderphone.com/v1') {
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${url.slice(base.length)}`
    const handler = routes[key]
    if (!handler) throw new Error(`unexpected request: ${key}`)
    const reply = await handler(init as RequestInit & { body?: string })
    if (reply instanceof Error) throw reply
    const status = reply.status ?? 200
    return {
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(reply.body),
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Requests the stub received, as "METHOD path". */
export function requests(fetchMock: ReturnType<typeof vi.fn>, base = 'https://api.thunderphone.com/v1') {
  return fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${String(url).slice(base.length)}`)
}

type Call = [string, { method?: string; headers: Record<string, string>; body?: string }]

/** The i-th request's URL, headers and parsed JSON body. */
export function call(fetchMock: ReturnType<typeof vi.fn>, i: number) {
  const [url, init] = fetchMock.mock.calls[i] as Call
  return { url, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) }
}

export const apiError = (status: number, error: string, message = error) => ({ status, body: { error, message } })
