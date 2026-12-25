/** `onError` / `errorCode` when the call was set up but its voice connection never came up. */
export const CONNECTION_FAILED = 'connection_failed'

export const CONNECTION_FAILED_MESSAGE =
  "We couldn't connect the call. Check your internet connection and turn off any VPN or ad blocker, then try again."

/** Shown in the widget when the call couldn't be set up at all; the API's own message is for the site's developer. */
export const CALL_NOT_STARTED_MESSAGE = "The call couldn't start. Please try again in a moment."

/**
 * Longest a call may stay on "Connecting" before we call it failed. Longer than
 * LiveKit's own 15 s limits, so a slow connection that recovers still gets through.
 */
export const CONNECT_TIMEOUT_MS = 20000
