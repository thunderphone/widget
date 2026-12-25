/** `errorCode` when the call was set up but its voice connection never came up. */
export const CONNECTION_FAILED = 'connection_failed'

/** What `onConnectionFailed` gets. */
export interface ConnectionFailure {
  error: typeof CONNECTION_FAILED
  /** Short, visitor-facing explanation (English). */
  message: string
}

export const CONNECTION_FAILED_MESSAGE =
  "We couldn't connect the call. Check your internet connection and turn off any VPN or ad blocker, then try again."

/** Shown in the widget when the call couldn't be set up at all; the API's own message is for the site's developer. */
export const CALL_NOT_STARTED_MESSAGE = "The call couldn't start. Please try again in a moment."

/**
 * Longest a call may stay on "Connecting" before we call it failed: a backstop
 * for when LiveKit doesn't give up by itself. Its own limits run one after the
 * other (15 s to reach the server, then 15 s for the audio), so leave room for both.
 */
export const CONNECT_TIMEOUT_MS = 35000
