import { micIssueRetryable, type MicIssueKind } from './micStatus'

interface MicNoticeProps {
  status: MicIssueKind
  message: string
  onRetry: () => void
  /** Which side of the bar the notice sits on. */
  placement: 'above' | 'below'
}

/**
 * Tells the visitor we can't hear them and how to fix it. Shown next to the
 * bar; the call keeps going. No retry where pressing one can't help: an
 * unanswered permission prompt (the browser's own Allow button fixes it) or
 * a browser that can't capture audio at all.
 */
export function MicNotice({ status, message, onRetry, placement }: MicNoticeProps) {
  const canRetry = micIssueRetryable(status)
  return (
    <div className={`tp-mic tp-mic--${placement} tp-mic--${status}`} role="alert">
      <svg className="tp-mic__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <line x1="2" y1="2" x2="22" y2="22" />
        <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
        <path d="M5 10v2a7 7 0 0 0 12 5" />
        <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
        <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
        <line x1="12" y1="19" x2="12" y2="22" />
      </svg>
      <span className="tp-mic__text">{message}</span>
      {canRetry && (
        <button type="button" className="tp-mic__retry" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}
