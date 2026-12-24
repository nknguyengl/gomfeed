// The part of the site statistics that loads only once the page is idle, on gomfeed.com's own build:
// PostHog's slim build with its analytics extensions. Imported statically here, so the bundler keeps
// only what is used; site-stats.tsx imports this file lazily.
import posthog from 'posthog-js/dist/module.slim';
import { AnalyticsExtensions } from 'posthog-js/dist/extension-bundles';

import { withoutQuery } from './without-query';

/** Sends one event; `sendBeacon` still gets out when the click leaves the page. */
export type Capture = (event: string, properties: Record<string, unknown>, options: { transport: 'sendBeacon' }) => void;

/**
 * Starts cookieless counting through gomfeed.com/gx and gives back the way to send an event.
 * With `hideQuery` the page's own addresses are sent without their query.
 */
export function startPostHog(key: string, hideQuery = false): Capture {
  posthog.init(key, {
    api_host: '/gx',
    ui_host: 'https://eu.posthog.com',
    // Nothing in cookies or storage: PostHog counts a visitor by a hash that changes every day.
    cookieless_mode: 'always',
    person_profiles: 'never',
    // The first page and each move to another page in the site.
    capture_pageview: 'history_change',
    autocapture: false,
    disable_session_recording: true,
    disable_surveys: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_performance: false,
    capture_exceptions: false,
    disable_external_dependency_loading: true,
    // Plain JSON, so the Worker can add the visitor's country.
    disable_compression: true,
    respect_dnt: true,
    ...(hideQuery && { before_send: (event) => event && withoutQuery(event, window.location.origin) }),
    __extensionClasses: { ...AnalyticsExtensions },
  });
  return (event, properties, options) => void posthog.capture(event, properties, options);
}
