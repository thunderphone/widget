# ThunderPhone Widget

Embed a ThunderPhone AI agent on any website. Visitors can talk to your agent from your site using their browser microphone, or type to it in a small chat panel.

## Installation

```bash
npm install @thunderphone/widget
```

## Quick Start

```tsx
import { ThunderPhoneWidget } from '@thunderphone/widget'
import '@thunderphone/widget/style.css'

function App() {
  return (
    <ThunderPhoneWidget
      publishableKey="pk_live_your_publishable_key"
    />
  )
}
```

## Setup

1. Log in to [app.thunderphone.com](https://app.thunderphone.com)
2. Go to **Developers** to create a publishable API key and configure allowed domains
3. Create a **Web Widget** and select the agent you want to expose
4. Use your publishable key in the widget code above

## Props

| Prop | Type | Required | Description |
|------|------|----------|-------------|
| `publishableKey` | `string` | Yes | Your publishable API key (`pk_live_...`). The agent is resolved from the key's configuration. |
| `apiBase` | `string` | No | API base URL (defaults to `https://api.thunderphone.com/v1`) |
| `onConnect` | `() => void` | No | Called when the voice session connects |
| `onDisconnect` | `() => void` | No | Called when the session ends |
| `onError` | `(error) => void` | No | Called on errors. Error has `error` (code) and `message` fields |
| `onConnectionFailed` | `(failure) => void` | No | Called when the voice connection never came up; see [Calls that don't connect](#calls-that-dont-connect) |
| `onMicIssue` | `(issue) => void` | No | Called when we can't hear the visitor; see [Microphone problems](#microphone-problems) |
| `micNotice` | `boolean` | No | Show the built-in "we can't hear you" notice. Defaults to `true`; `false` hides it while `onMicIssue` still fires |
| `className` | `string` | No | Additional CSS class for the widget container |
| `ringtone` | `boolean \| string` | No | Play a ringtone while connecting. `true` for default, or a URL for custom audio. Disabled by default |
| `channels` | `'voice' \| 'text' \| 'both'` | No | Narrow how visitors can reach the agent; see [Text chat](#text-chat). Defaults to whatever the key offers |
| `context` | `string` | No | Factual context about the page, sent to the agent with each call or chat |
| `language` | `string` | No | Language code or locale for the call or chat, e.g. `"es"` or `"fr-FR"` |
| `position` | `'bottom-right' \| 'bottom-left' \| 'top-right' \| 'top-left'` | No | Corner of the page. Defaults to `'bottom-right'` |
| `theme` | `'light' \| 'dark'` | No | Color theme. Defaults to `'light'` |
| `primaryColor` | `string` | No | Accent color for the buttons and the visitor's chat bubbles |
| `title` | `string` | No | Title in the bar and chat panel. Defaults to `'Voice assistant'`, or `'Chat assistant'` for a text-only widget and while a chat is open |

## Text chat

Visitors can type to your agent instead of talking. It's the same agent, with the same prompt and tools; the chat shows up with your calls in ThunderPhone, with its transcript, summary and data fields.

Turn it on per widget in ThunderPhone: in the widget's settings choose whether visitors can talk, type or both (or ask Zeus to change it). The widget reads that setting from your publishable key, so there's nothing to change in your code.

- **Both:** a **Type instead** link next to the call button opens a chat panel above the bar (below it for the top positions). The call button is disabled while the chat is open, and the link is hidden during a call.
- **Text only:** the bar's button starts a chat instead of a call. The widget reads the setting when it loads, so for that first moment it shows the mic button, then switches to the chat button.
- **Voice only:** the widget looks exactly as before.

The chat panel uses the widget's `theme`, `primaryColor`, `position` and `title`. Replies arrive whole, with typing dots while the agent writes. A chat stays open across page reloads in the same browser tab; closing it (× or Escape) ends it. When the agent ends the chat, the panel says so and offers **Start a new chat**.

The `channels` prop can only take channels away from what the key offers, never add one:

```tsx
// Only offer typing on this page, even if the key also allows calls
<ThunderPhoneWidget publishableKey="pk_live_your_publishable_key" channels="text" />
```

If the key's settings can't be loaded (for example an older API, or a blocked request), the widget shows the voice bar as it always has. If `channels` and the key have nothing in common (say `channels="voice"` on a text-only key), the widget renders nothing and logs a console warning, since neither way would work.

When ThunderPhone protects chats with Cloudflare Turnstile, the widget loads Cloudflare's script as a chat starts and only then; most visitors never see a challenge. Keys without it never load anything from Cloudflare.

### Chat hook

`useThunderPhoneChat` runs the chat without the built-in UI:

```tsx
import { useState } from 'react'
import { useThunderPhoneChat } from '@thunderphone/widget'

function CustomChat() {
  const chat = useThunderPhoneChat({ publishableKey: 'pk_live_your_publishable_key' })
  const [text, setText] = useState('')
  if (!chat.available) return null

  if (chat.status === 'idle') return <button onClick={chat.start}>Chat with us</button>

  return (
    <div>
      {chat.messages.map((m, i) => <p key={i} className={m.role}>{m.text}</p>)}
      {(chat.status === 'starting' || chat.status === 'sending') && <p>…</p>}
      {chat.error && <p>{chat.error} {chat.canRetry && <button onClick={chat.retry}>Try again</button>}</p>}
      {chat.turnstile}
      <form onSubmit={(e) => { e.preventDefault(); chat.sendMessage(text); setText('') }}>
        <input value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} />
      </form>
      <button onClick={chat.end}>Close</button>
    </div>
  )
}
```

Render `chat.turnstile` inside your chat UI when it isn't null: Turnstile draws a challenge there in the rare case it needs a click.

| Option | Type | Required | Description |
|--------|------|----------|-------------|
| `publishableKey` | `string` | Yes | Your publishable API key |
| `apiBase` | `string` | No | API base URL override |
| `channels` | `'voice' \| 'text' \| 'both'` | No | Narrow the key's channels; `available` is true only when both allow text |
| `context` | `string` | No | Page context, sent when the chat starts |
| `language` | `string` | No | Language code or locale, sent when the chat starts |
| `variables` | `object` | No | Variables for the agent, sent when the chat starts |
| `onError` | `(error) => void` | No | Called when starting or sending fails, with `error` (code) and `message` |

| Property | Type | Description |
|----------|------|-------------|
| `available` | `boolean` | Text chat is on for this key |
| `channels` | `'voice' \| 'text' \| 'both' \| null` | What to offer: the key's setting narrowed by `channels`; `'voice'` until it loads or if it can't; `null` when they share no channel |
| `status` | `'idle' \| 'starting' \| 'open' \| 'sending' \| 'ended' \| 'error'` | `sending` while waiting for the agent's reply, including after a reload that happened mid-reply |
| `messages` | `{ role: 'visitor' \| 'agent', text: string }[]` | The conversation, oldest first |
| `error` | `string \| undefined` | Visitor-facing text for the last failure |
| `errorCode` | `string \| undefined` | API error code, e.g. `rate_limited` or `turnstile_failed` |
| `canRetry` | `boolean` | Whether `retry()` can redo the failed start or message |
| `endReason` | `string \| null` | Why the chat ended: `visitor_closed`, `agent_ended`, `idle` or `cap` |
| `chatId` | `string \| null` | The open chat's id |
| `start` | `() => Promise<void>` | Start a chat (or a new one after the last ended) |
| `sendMessage` | `(text: string) => Promise<void>` | Send a message of up to 1000 characters |
| `retry` | `() => Promise<void>` | Retry the failed start or message |
| `end` | `() => void` | End the chat and forget it |
| `turnstile` | `ReactNode` | Render it in your chat UI when not null |

## Headless Hook

Use the `useThunderPhone` hook to build a completely custom UI while the widget handles the voice connection.

```tsx
import { useThunderPhone } from '@thunderphone/widget'

function CustomCallButton() {
  const phone = useThunderPhone({
    publishableKey: 'pk_live_your_publishable_key',
  })

  const handleClick = () => {
    if (phone.state === 'connected') {
      phone.disconnect()
    } else {
      phone.connect()
    }
  }

  return (
    <>
      <button onClick={handleClick} disabled={phone.state === 'connecting'}>
        {phone.state === 'connecting'
          ? 'Connecting...'
          : phone.state === 'connected'
            ? 'End call'
            : 'Start call'}
      </button>
      {phone.audio}
    </>
  )
}
```

**Important:** Always render `phone.audio` somewhere in your component tree. It's an invisible element that handles the audio connection.

### Hook Options

| Option | Type | Required | Description |
|--------|------|----------|-------------|
| `publishableKey` | `string` | Yes | Your publishable API key |
| `apiBase` | `string` | No | API base URL override |
| `onConnect` | `() => void` | No | Called when the voice session connects |
| `onDisconnect` | `() => void` | No | Called when the session ends |
| `onError` | `(error) => void` | No | Called on errors |
| `onConnectionFailed` | `(failure) => void` | No | Called when the voice connection never came up; see [Calls that don't connect](#calls-that-dont-connect) |
| `onMicIssue` | `(issue) => void` | No | Called when we can't hear the visitor; see [Microphone problems](#microphone-problems) |
| `ringtone` | `boolean \| string` | No | Play a ringtone while connecting. `true` for default, or a URL for custom audio |

### Hook Return Value

| Property | Type | Description |
|----------|------|-------------|
| `state` | `'idle' \| 'connecting' \| 'connected' \| 'disconnected' \| 'error'` | Current connection state |
| `connect` | `() => void` | Start a voice session |
| `disconnect` | `() => void` | End the current session |
| `toggleMute` | `() => void` | Toggle microphone mute |
| `isMuted` | `boolean` | Whether the mic is muted |
| `error` | `string \| undefined` | Error message if state is `'error'` |
| `errorCode` | `string \| undefined` | Code behind `error`, e.g. `connection_failed` |
| `agentName` | `string \| undefined` | Name of the connected agent |
| `audio` | `ReactNode` | Invisible element — must be rendered in the tree |
| `micStatus` | `'unknown' \| 'ok' \| 'denied' \| 'no_device' \| 'unsupported' \| 'failed' \| 'prompt' \| 'silent'` | Whether the visitor's microphone reaches us |
| `micMessage` | `string \| undefined` | Short English explanation and fix for a mic problem |
| `micIssue` | `{ kind, message, errorName?, reason? } \| undefined` | The current mic problem in full |
| `retryMic` | `() => void` | Ask for the mic again (outside a call) or restart it (during one) |

## Calls that don't connect

If the visitor's browser can't open the voice connection (often a VPN, firewall or ad blocker), or the call is still connecting after 35 s, the widget stops and shows a notice with **Try again**. It calls `onConnectionFailed({ error: 'connection_failed', message })`, then `onDisconnect`; `onError` isn't called. With the headless hook, `state` is `'error'` and `errorCode` is `connection_failed`.

If the call couldn't be set up at all, the widget shows a notice too, and `onError` gets the API's error code.

## Microphone problems

A visitor whose mic isn't reaching the agent hears the agent fine and otherwise has no idea. The widget shows them a notice with how to fix it (and a **Try again** button where that helps) while the call keeps going. A `denied` notice stays up after the call ends, until the visitor retries or starts another call, so they can fix it first; the others go away with the call. Pass `micNotice={false}` to draw your own instead. With the headless hook, render `phone.micStatus` / `phone.micMessage` yourself.

| `micStatus` | When |
|-------------|------|
| `unknown` | No mic attempt yet |
| `ok` | The mic works |
| `denied` | Mic access blocked (`NotAllowedError`, `SecurityError`). `reason: 'system'` when the operating system blocks the browser (Chrome's "Permission denied by system"); the message then points at the OS privacy settings instead of the address bar |
| `no_device` | No microphone (`NotFoundError`, `OverconstrainedError`) |
| `unsupported` | The browser can't capture audio on this page: no `navigator.mediaDevices` (e.g. an insecure `http://` page) or LiveKit's `DeviceUnsupportedError`. No retry button |
| `failed` | Mic exists but couldn't start or publish (`NotReadableError`, `AbortError`, publish errors) |
| `prompt` | Connected for 5 s while the browser's permission prompt is unanswered. No retry button |
| `silent` | Connected and unmuted, but the mic carried near-digital silence (peak under -90 dBFS) for 10 s, not counting time while the agent was speaking: a muted, unplugged or wrong input, not a quiet visitor. Clears on the first sound |

`onMicIssue({ kind, message, errorName?, reason? })` fires once per kind per call, e.g. for analytics:

```tsx
useThunderPhone({
  publishableKey,
  onMicIssue: (issue) => analytics.capture('mic_issue', { kind: issue.kind }),
})
```

## Ringtone

Play a ringing sound while the widget connects, to simulate a phone call:

```tsx
<ThunderPhoneWidget
  publishableKey="pk_live_your_publishable_key"
  ringtone={true}
/>
```

Use a custom audio file by passing a URL:

```tsx
<ThunderPhoneWidget
  publishableKey="pk_live_your_publishable_key"
  ringtone="https://example.com/my-ringtone.mp3"
/>
```

The ringtone loops during the `connecting` state and fades out when the agent connects. It is opt-in and disabled by default.

The headless hook accepts the same option:

```tsx
const phone = useThunderPhone({ publishableKey, ringtone: true })
```

And the script-tag mount API:

```js
ThunderPhone.mount({ element: '#thunderphone', publishableKey: '...', ringtone: true })
```

## Styling

The widget uses plain CSS with `tp-` prefixed classes, so it won't conflict with your styles. You can override any of these classes:

| Class | Element |
|-------|---------|
| `.tp-widget` | Outer container (flex column: chat panel or mic notice, then the bar) |
| `.tp-button` | All buttons (circular, 44px) |
| `.tp-button--start` | Start/mic button |
| `.tp-button--mute` | Mute toggle button |
| `.tp-button--end` | End call button |
| `.tp-status` | Status text container |
| `.tp-status__name` | Agent name |
| `.tp-status__text` | Connection state / timer |
| `.tp-type` | "Type instead" link |
| `.tp-chat` | Chat panel |
| `.tp-chat__msg--visitor` / `.tp-chat__msg--agent` | Chat bubbles |
| `.tp-chat__input` / `.tp-chat__send` | Chat input and send button |

Example — custom colors:

```css
.tp-button--start {
  background: #4f46e5;
}
.tp-button--start:hover {
  background: #4338ca;
}
```

## Domain Restrictions

Your publishable key can be restricted to specific domains in the Developers settings page. Requests from unlisted domains will be rejected. `localhost` is always allowed for development.

Wildcard subdomains are supported: `*.example.com` matches `app.example.com`, `docs.example.com`, etc.

## CDN / Script Tag

If you're not using a bundler, you can load the widget via script tag. This version bundles React internally so no dependencies are needed.

```html
<link rel="stylesheet" href="https://cdn.thunderphone.com/widget/v0.4.0/style.css" />
<script src="https://cdn.thunderphone.com/widget/v0.4.0/widget.js"></script>

<div id="thunderphone"></div>

<script>
  ThunderPhone.mount({
    element: '#thunderphone',
    publishableKey: 'pk_live_your_publishable_key',
  })
</script>
```

Use `latest` instead of a version number for the most recent release (cached for 5 minutes):

```
https://cdn.thunderphone.com/widget/latest/widget.js
https://cdn.thunderphone.com/widget/latest/style.css
```

`ThunderPhone.mount()` accepts the same options as the React component props above (including `channels`), plus `element` (CSS selector or DOM element). It returns a handle for cleanup:

```js
const widget = ThunderPhone.mount({ element: '#thunderphone', publishableKey: '...' })

// Later, to remove the widget:
widget.unmount()
```

## License

MIT
