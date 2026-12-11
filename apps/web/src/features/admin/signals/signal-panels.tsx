'use client';

import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { BrandLogo } from '@gomfeed/web-kit/brand-logo';

import { useNow } from '@/data/data-source-context';
import { formatRelative } from '@/lib/format';

import { CountUp } from './count-up';
import type { SignalRoom } from './signal-state';
import { useSignalText } from './signal-text';

/** Industries the leads panel lists. */
const TOP_INDUSTRIES = 5;
/** An error rate at or above this shows in the warning color on the LLM panel. */
const LLM_WARN_RATE = 0.02;

type Tone = 'ok' | 'warn' | 'bad' | 'off';

/** A state dot with its word beside it, so color never carries the meaning alone. */
function Dot({ tone, ping, label }: { tone: Tone; ping?: boolean; label: string }) {
  return <span className="sr-dot" data-tone={tone} data-ping={ping ? '' : undefined} role="img" aria-label={label} />;
}

/** Open threshold alerts, worst first, then the latest notices sent to the operators. */
export function AlertsPanel({ room }: { room: SignalRoom }) {
  const t = useTranslations('admin.signals');
  const format = useFormatter();
  const now = useNow();
  const { alertTitle, alertDetail } = useSignalText();
  return (
    <section className="sr-panel" aria-labelledby="sr-alerts-title" aria-live="polite">
      <div className="sr-head">
        <h2 id="sr-alerts-title">{t('alerts.title')}</h2>
        <small>{t('alerts.open', { count: room.alerts.length })}</small>
      </div>
      {room.alerts.length ? (
        <ul className="sr-alerts">
          {room.alerts.map((alert) => {
            const detail = alertDetail(alert);
            return (
              <li key={alert.key} data-alert={alert.key}>
                <Dot tone={alert.severity} label={t(`level.${alert.severity}`)} />
                <div>
                  <b>{alertTitle(alert)}</b>
                  <span>
                    {detail ? `${detail} · ` : null}
                    {t('alerts.opened', { ago: formatRelative(format, alert.openedAt, now) })}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="sr-empty">{t('alerts.none')}</p>
      )}
      <div className="sr-head sr-sub">
        <h2>{t('ops.title')}</h2>
      </div>
      {room.opsNotices.length ? (
        <ul className="sr-ops">
          {room.opsNotices.map((notice) => (
            <li key={notice.id}>
              <time dateTime={notice.at} title={format.dateTime(new Date(notice.at), 'dateTime')}>
                {format.dateTime(new Date(notice.at), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
              </time>
              <span>{notice.text}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sr-empty">{t('ops.none')}</p>
      )}
    </section>
  );
}

/** Sources that failed most in a row, with where they belong and the code of their last run. */
export function FailingPanel({ room }: { room: SignalRoom }) {
  const t = useTranslations('admin.signals');
  const { n } = useSignalText();
  return (
    <section className="sr-panel" aria-labelledby="sr-failing-title">
      <div className="sr-head">
        <h2 id="sr-failing-title">{t('failing.title')}</h2>
      </div>
      {room.failingSources.length ? (
        <ul className="sr-rows sr-failing">
          {room.failingSources.map((source, i) => (
            <li key={`${source.scope}:${source.channel}:${source.label ?? source.workspaceName ?? ''}:${i}`}>
              <BrandLogo name={source.channel} />
              <div className="sr-two">
                <span>{source.scope === 'pool' ? (source.label ?? t('failing.pool')) : (source.workspaceName ?? source.channel)}</span>
                <small>{t('failing.count', { count: n(source.failCount) })}</small>
              </div>
              {source.lastErrorCode ? <span className="sr-code">{source.lastErrorCode}</span> : <span />}
            </li>
          ))}
        </ul>
      ) : (
        <p className="sr-empty">{t('failing.none')}</p>
      )}
    </section>
  );
}

/** Agents in trouble first, with what each is doing or since when it is gone. */
export function AgentsPanel({ room }: { room: SignalRoom }) {
  const t = useTranslations('admin.signals');
  const format = useFormatter();
  const now = useNow();
  const { agents } = room;
  return (
    <section className="sr-panel" aria-labelledby="sr-agents-title">
      <div className="sr-head">
        <h2 id="sr-agents-title">{t('agents.title')}</h2>
        <small>{t('agents.online', { online: agents.online, total: agents.total })}</small>
      </div>
      {agents.list.length ? (
        <ul className="sr-rows sr-agents">
          {agents.list.map((agent) => (
            <li key={agent.id}>
              <Dot tone={agent.online ? 'ok' : 'bad'} ping={agent.online && agent.runningJobs > 0} label={t(`level.${agent.online ? 'ok' : 'bad'}`)} />
              <span title={agent.workspaceName}>{agent.hostname}</span>
              <small>
                {agent.online
                  ? agent.runningJobs
                    ? t('agents.running', { count: agent.runningJobs })
                    : t('agents.idle')
                  : agent.lastSeenAt
                    ? t('agents.offline', { ago: formatRelative(format, agent.lastSeenAt, now) })
                    : t('agents.neverSeen')}
              </small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sr-empty">{t('agents.none')}</p>
      )}
    </section>
  );
}

/** Model calls per task in the window and the share of them that failed. */
export function LlmPanel({ room, still }: { room: SignalRoom; still: boolean }) {
  const t = useTranslations('admin.signals');
  const task = useTranslations('settings.llm.routing.tasks');
  const { percent } = useSignalText();
  return (
    <section className="sr-panel" aria-labelledby="sr-llm-title">
      <div className="sr-head">
        <h2 id="sr-llm-title">{t('llm.title')}</h2>
        <small>{t('llm.head')}</small>
      </div>
      <ul className="sr-llm">
        {(Object.keys(room.llm) as (keyof SignalRoom['llm'])[]).map((key) => {
          const { calls, errors } = room.llm[key];
          const rate = calls ? errors / calls : 0;
          return (
            <li key={key}>
              <span>{task(key)}</span>
              <span>
                <CountUp value={calls} still={still} />
              </span>
              <span data-tone={rate >= LLM_WARN_RATE ? 'warn' : undefined}>{percent(rate)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Twelve days as bars, the last one today. */
function Spark({ series }: { series: readonly number[] }) {
  const top = Math.max(1, ...series);
  return (
    <div className="sr-spark" aria-hidden>
      {series.map((value, i) => (
        <i key={i} style={{ height: `${Math.max(4, (value / top) * 100)}%` }} />
      ))}
    </div>
  );
}

/** Workspaces, group discovery and leads by industry, under the room. */
export function StatsRow({ room, still }: { room: SignalRoom; still: boolean }) {
  const t = useTranslations('admin.signals');
  const locale = useLocale();
  const { n } = useSignalText();
  const { workspaces, groups, leadsByIndustry } = room;
  const top = leadsByIndustry.top.slice(0, TOP_INDUSTRIES);
  const most = Math.max(1, ...top.map((i) => i.leads));
  return (
    <div className="sr-stats">
      <section className="sr-panel sr-stat" aria-labelledby="sr-ws-title">
        <div className="sr-head">
          <h2 id="sr-ws-title">{t('workspaces.title')}</h2>
        </div>
        <strong>
          <CountUp value={workspaces.total} still={still} />
        </strong>
        <p>{t('workspaces.line', { today: n(workspaces.signupsToday) })}</p>
        <Spark series={workspaces.series} />
      </section>
      <section className="sr-panel sr-stat" aria-labelledby="sr-groups-title">
        <div className="sr-head">
          <h2 id="sr-groups-title">{t('groups.title')}</h2>
        </div>
        <strong>
          <CountUp value={groups.admitted} still={still} />
          <small>{t('groups.capacity', { capacity: n(groups.capacity) })}</small>
        </strong>
        <p>{t('groups.line', { candidates: n(groups.candidates), probed: n(groups.probed), retired: n(groups.retired) })}</p>
        <Spark series={groups.series} />
      </section>
      <section className="sr-panel" aria-labelledby="sr-industries-title">
        <div className="sr-head">
          <h2 id="sr-industries-title">{t('industries.title')}</h2>
          <small className="sr-num">
            <CountUp value={leadsByIndustry.total} still={still} />
          </small>
        </div>
        {top.length ? (
          <ul className="sr-bars">
            {top.map((industry) => (
              <li key={industry.industryId}>
                <span>{locale === 'vi' ? industry.nameVi : industry.nameEn}</span>
                <span className="sr-num">{n(industry.leads)}</span>
                <i aria-hidden>
                  <i style={{ width: `${(industry.leads / most) * 100}%` }} />
                </i>
              </li>
            ))}
          </ul>
        ) : (
          <p className="sr-empty">{t('industries.none')}</p>
        )}
      </section>
    </div>
  );
}
