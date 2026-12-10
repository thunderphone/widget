/**
 * Cloudflare Turnstile, loaded only for keys whose config carries a site key.
 * https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
 */

export const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const TURNSTILE_SCRIPT_PREFIX = 'https://challenges.cloudflare.com/turnstile/v0/api.js'
/** Long enough for a visitor to answer an interactive challenge. */
export const TURNSTILE_TIMEOUT_MS = 60_000

export interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string | null | undefined
  remove(widgetId: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let loading: Promise<TurnstileApi> | null = null

/** Load Cloudflare's script once per page (or reuse one the host page loaded). */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (loading) return loading
  const pending = new Promise<TurnstileApi>((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(`script[src^="${TURNSTILE_SCRIPT_PREFIX}"]`)
    const created = !script
    if (!script) {
      script = document.createElement('script')
      script.src = TURNSTILE_SCRIPT_URL
      script.async = true
      script.defer = true
    }
    const el = script
    el.addEventListener('load', () => {
      if (window.turnstile) resolve(window.turnstile)
      else reject(new Error('turnstile_unavailable'))
    })
    el.addEventListener('error', () => {
      if (created) el.remove()
      reject(new Error('turnstile_load_failed'))
    })
    if (created) document.head.appendChild(el)
  })
  // A failed load may be retried later.
  pending.catch(() => {
    if (loading === pending) loading = null
  })
  loading = pending
  return pending
}

/** Test hook: forget the loaded script. */
export function resetTurnstileForTests() {
  loading = null
}

/**
 * Render a Turnstile widget into `container` and resolve with its token. The
 * widget shows only when Cloudflare needs the visitor to interact; it is
 * removed once there is a token (each token is good for one chat).
 */
export async function getTurnstileToken(
  siteKey: string,
  container: HTMLElement,
  timeoutMs = TURNSTILE_TIMEOUT_MS,
): Promise<string> {
  const turnstile = await loadTurnstile()
  return new Promise<string>((resolve, reject) => {
    let widgetId: string | null | undefined
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (widgetId) {
        try { turnstile.remove(widgetId) } catch { /* already gone */ }
      }
      fn()
    }
    const fail = (reason: string) => finish(() => reject(new Error(reason)))
    const timer = setTimeout(() => fail('turnstile_timeout'), timeoutMs)
    try {
      widgetId = turnstile.render(container, {
        sitekey: siteKey,
        appearance: 'interaction-only',
        size: 'flexible',
        callback: (token: string) => finish(() => resolve(token)),
        'error-callback': () => fail('turnstile_error'),
        'expired-callback': () => fail('turnstile_expired'),
        'timeout-callback': () => fail('turnstile_timeout'),
      })
      // A callback that ran inside render() could not remove the widget yet.
      if (settled && widgetId) {
        try { turnstile.remove(widgetId) } catch { /* already gone */ }
      }
    } catch {
      fail('turnstile_error')
    }
  })
}
