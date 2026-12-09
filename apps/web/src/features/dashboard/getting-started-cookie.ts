// The cookie that says a member hid the getting-started card in a workspace. It is a cookie, not
// browser storage, so the server draws the dashboard without a hidden card instead of drawing it and
// taking it away after hydration. Shared by the workspace layouts (read) and the client hook (read
// and write), so it has no 'use client' or server-only import.

/** One cookie per user and workspace in this browser. */
export const gettingStartedCookie = (userId: string, ws: string) => `gf_gs_hidden_${userId}_${ws}`;

/** Kept a year; hiding again or bringing the card back renews or clears it. */
export const GETTING_STARTED_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
