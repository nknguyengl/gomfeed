/**
 * The computer the app runs on, from the webview's user agent: WKWebView says "Macintosh", WebView2
 * says "Windows". Read at each call, so a test can set the agent it needs.
 */
export const isMac = () => navigator.userAgent.includes('Macintosh');
export const isWindows = () => navigator.userAgent.includes('Windows');
