'use client';

import { LlmTask, SIGNAL_HOT_SCORE, type SignalRecent, type SignalSnapshot, TIKTOK_COOKIE_ALERT_KEY, TIKTOK_SILENT_ALERT_KEY } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';

import { formatCount } from '@/lib/format';

type Alert = SignalSnapshot['alerts'][number];

/** The chat app a notice went out through, by its brand name. */
const VIA_NAME = { telegram: 'Telegram', discord: 'Discord', zalo: 'Zalo' } as const;

const asNumber = (value: string | number | undefined): number => (typeof value === 'number' ? value : Number(value ?? 0));
const asText = (value: string | number | undefined): string => (value === undefined ? '' : String(value));

/**
 * The room's sentences: one line per signal for the reading line and the log, and a title and a
 * detail per alert, built from its key and facts. Task names are the app's own labels.
 */
export function useSignalText() {
  const t = useTranslations('admin.signals');
  const task = useTranslations('settings.llm.routing.tasks');
  const format = useFormatter();
  const n = (value: number) => formatCount(format, value);
  const percent = (rate: number) => format.number(rate, { style: 'percent', maximumFractionDigits: 1 });

  function eventText(event: SignalRecent): string {
    const workspace = event.workspaceName ?? t('event.someWorkspace');
    switch (event.kind) {
      case 'read': {
        const where = event.scope === 'pool' ? (event.label ?? t('event.pool')) : workspace;
        return event.ok
          ? t('event.read', { channel: event.channel, where, count: event.new })
          : t('event.readFailed', { channel: event.channel, where, code: event.errorCode ?? '—' });
      }
      case 'classify':
        return t('event.classify', { posts: n(event.posts), matched: n(event.matched), where: event.scope === 'pool' ? t('event.pool') : workspace });
      case 'detect':
        return t('event.detect', { workspace, posts: n(event.posts), leads: n(event.leads) });
      case 'lead':
        return t('event.lead', { workspace, hot: event.score >= SIGNAL_HOT_SCORE ? 'yes' : 'no', score: Math.round(event.score * 100) });
      case 'notice':
        return t('event.notice', { workspace, via: VIA_NAME[event.via] });
      case 'agent':
        return t('event.agent', { workspace, status: event.status });
      case 'llm':
        return t('event.llm', { task: task(event.task), calls: n(event.calls), errors: n(event.errors) });
      case 'ops':
        return t('event.ops', { text: event.text });
      case 'alert':
        return alertTitle({ key: event.key, facts: event.facts });
    }
  }

  function alertTitle({ key, facts }: Pick<Alert, 'key' | 'facts'>): string {
    if (key === 'reads:silent') return t('alerts.silent', { minutes: facts.minutes === undefined ? 'none' : n(asNumber(facts.minutes)) });
    if (key === 'pool:no-classify') return t('alerts.poolNoClassify');
    if (key === TIKTOK_COOKIE_ALERT_KEY) return t('alerts.tiktokCookie');
    if (key === TIKTOK_SILENT_ALERT_KEY) return t('alerts.tiktokSilent', { hours: facts.hours === undefined ? 'none' : n(asNumber(facts.hours)) });
    if (key.startsWith('catalog:empty:')) return t('alerts.catalogEmpty', { industry: asText(facts.industry), workspaces: n(asNumber(facts.workspaces)) });
    if (key.startsWith('catalog:retired:')) return t('alerts.catalogRetired', { industry: asText(facts.industry), workspaces: n(asNumber(facts.workspaces)) });
    if (key.startsWith('reads:')) return t('alerts.readFailures', { channel: asText(facts.channel), failed: n(asNumber(facts.failed)), reads: n(asNumber(facts.reads)) });
    if (key.startsWith('agent:')) return t('alerts.agentSilent', { hostname: asText(facts.hostname), minutes: n(asNumber(facts.minutes)) });
    if (key.startsWith('llm:')) {
      const name = asText(facts.task);
      const known = LlmTask.safeParse(name);
      return t('alerts.llmErrors', { task: known.success ? task(known.data) : name, errors: n(asNumber(facts.errors)), calls: n(asNumber(facts.calls)) });
    }
    return t('alerts.other', { key });
  }

  function alertDetail({ key, facts }: Pick<Alert, 'key' | 'facts'>): string | null {
    if (key === 'reads:silent') return t('alerts.silentDetail');
    if (key === 'pool:no-classify') return t('alerts.poolNoClassifyDetail');
    if (key === TIKTOK_COOKIE_ALERT_KEY) return t('alerts.tiktokCookieDetail', { minutes: n(asNumber(facts.minutes)) });
    if (key === TIKTOK_SILENT_ALERT_KEY) return t('alerts.tiktokSilentDetail', { feeds: n(asNumber(facts.feeds)) });
    if (key.startsWith('catalog:empty:')) return t('alerts.catalogEmptyDetail');
    if (key.startsWith('catalog:retired:')) return t('alerts.catalogRetiredDetail');
    if (key.startsWith('reads:')) return t('alerts.readFailuresDetail', { rate: percent(asNumber(facts.rate)) });
    if (key.startsWith('agent:')) return t('alerts.agentSilentDetail');
    if (key.startsWith('llm:')) return t('alerts.llmErrorsDetail', { rate: percent(asNumber(facts.rate)) });
    return null;
  }

  return { eventText, alertTitle, alertDetail, n, percent };
}
