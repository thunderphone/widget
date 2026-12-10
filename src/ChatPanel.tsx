import { useEffect, useRef, useState, type FormEvent } from 'react'
import { MAX_CHAT_MESSAGE_LENGTH } from './chat'
import type { UseThunderPhoneChatReturn } from './useThunderPhoneChat'

interface ChatPanelProps {
  chat: UseThunderPhoneChatReturn
  title: string
  /** Which side of the bar the panel sits on. */
  placement: 'above' | 'below'
  onClose: () => void
}

/** Show a character count once the visitor is this close to the limit. */
const COUNT_FROM = MAX_CHAT_MESSAGE_LENGTH - 100

/** The compact text chat that opens next to the bar. */
export function ChatPanel({ chat, title, placement, onClose }: ChatPanelProps) {
  const [draft, setDraft] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const pending = chat.status === 'starting' || chat.status === 'sending'
  const ended = chat.status === 'ended'
  const canType = !!chat.chatId && !ended
  const canSend = canType && (chat.status === 'open' || chat.status === 'error') && draft.trim().length > 0

  // Keep the newest message in view.
  useEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [chat.messages.length, pending, chat.error, ended])

  // Put the cursor in the input once the chat is ready, unless the visitor
  // has moved on to something else on the page meanwhile.
  const ready = chat.status === 'open'
  useEffect(() => {
    const input = inputRef.current
    if (!ready || !input) return
    const active = document.activeElement
    if (!active || active === document.body || input.closest('.tp-widget')?.contains(active)) input.focus()
  }, [ready])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!canSend) return
    const text = draft
    setDraft('')
    void chat.sendMessage(text)
  }

  return (
    <section
      className={`tp-chat tp-chat--${placement}`}
      aria-label={`Chat with ${title}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="tp-chat__head">
        <span className="tp-chat__title">{title}</span>
        <button type="button" className="tp-chat__close" onClick={onClose} aria-label="Close chat" title="Close chat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </header>

      <div
        ref={listRef}
        className="tp-chat__list"
        role="log"
        aria-live="polite"
        aria-busy={pending}
        aria-label="Messages"
      >
        {chat.messages.length === 0 && !pending && !ended && !chat.error && (
          <p className="tp-chat__hint">Ask a question to get started.</p>
        )}
        {chat.messages.map((m, i) => (
          <div key={i} className={`tp-chat__msg tp-chat__msg--${m.role}`}>
            <span className="tp-sr">{m.role === 'visitor' ? 'You: ' : `${title}: `}</span>
            {m.text}
          </div>
        ))}
        {pending && (
          <div className="tp-chat__msg tp-chat__msg--agent tp-chat__typing" aria-hidden="true">
            <span /><span /><span />
          </div>
        )}
        {ended && <p className="tp-chat__ended">Chat ended</p>}
      </div>

      {chat.turnstile}

      {chat.error && (
        <div className="tp-chat__error" role="alert">
          <span>{chat.error}</span>
          {chat.canRetry && (
            <button type="button" className="tp-chat__pill" onClick={() => void chat.retry()}>
              Try again
            </button>
          )}
        </div>
      )}

      {ended ? (
        <div className="tp-chat__foot">
          <button type="button" className="tp-chat__new" onClick={() => void chat.start()}>
            Start a new chat
          </button>
        </div>
      ) : (
        <form className="tp-chat__form" onSubmit={submit}>
          <input
            ref={inputRef}
            className="tp-chat__input"
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={MAX_CHAT_MESSAGE_LENGTH}
            placeholder="Type a message…"
            aria-label="Message"
            autoComplete="off"
            enterKeyHint="send"
            disabled={!canType}
          />
          {draft.length >= COUNT_FROM && (
            <span className="tp-chat__count" aria-live="polite">
              {draft.length}/{MAX_CHAT_MESSAGE_LENGTH}
            </span>
          )}
          <button type="submit" className="tp-chat__send" disabled={!canSend} aria-label="Send message" title="Send">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="19" x2="12" y2="5" />
              <polyline points="5 12 12 5 19 12" />
            </svg>
          </button>
        </form>
      )}
    </section>
  )
}
