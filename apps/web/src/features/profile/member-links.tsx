'use client';

import type { LinkCode, MemberLink, MemberLinkChannel, MemberLinkList } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheckIcon, InfoIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { BrandLogo } from '@gomfeed/web-kit/brand-logo';

import { FormAlert } from '@/components/app/form-alert';
import { QueryState } from '@/components/app/query-state';
import { StatusBadge } from '@/components/app/status-badge';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useHubFetcher } from '@/data/data-source-context';
import { createLinkCode, removeMemberLink } from '@/data/hub/links';
import { memberLinksQuery } from '@/data/queries';
import { useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { useCan } from '@/lib/permissions';

const CHANNEL_LABEL: Record<MemberLinkChannel, string> = { telegram: 'Telegram', discord: 'Discord', zalo: 'Zalo' };

/** While a code is open, the link list is read this often so the new link shows up by itself. */
export const LINK_POLL_MS = 2000;

/** A code just issued, with the channel's link as it was then: a different link means the code was used. */
interface OpenCode {
  code: LinkCode;
  linkBefore: string | null;
}

const linkSignature = (link: MemberLink | undefined): string | null => (link ? JSON.stringify(link) : null);

export function formatLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Re-renders every second while `active`; returns the current time. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** The member's own chat links: link Telegram, Discord or Zalo with a one-time code, see the links, unlink. */
export function MemberLinks({ ws }: { ws: string }) {
  const t = useTranslations('profile.links');
  const fetcher = useHubFetcher();
  const links = useQuery(memberLinksQuery(fetcher, ws));
  return (
    <QueryState query={links} errorTitle={t('loadFailed')}>
      {(list) => (
        <div className="flex flex-col gap-6">
          <LinkedChats ws={ws} list={list} />
          <ChannelSection ws={ws} channel="telegram" />
          {/* A workspace without a Discord bot has nothing to link there; Telegram stays as the default channel. */}
          {list.discord.available || list.discord.botUsername !== null ? <ChannelSection ws={ws} channel="discord" /> : null}
          {list.zalo.available || list.zalo.botName !== null ? <ChannelSection ws={ws} channel="zalo" /> : null}
        </div>
      )}
    </QueryState>
  );
}

function LinkedChats({ ws, list }: { ws: string; list: MemberLinkList }) {
  const t = useTranslations('profile.links');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const unlink = useMutation({
    mutationFn: ({ ws, channel }: { ws: string; channel: MemberLinkChannel }) => removeMemberLink(fetcher, ws, channel),
    onSuccess: async (_data, { ws, channel }) => {
      toast(t('unlinked', { channel: CHANNEL_LABEL[channel] }));
      await qc.invalidateQueries({ queryKey: memberLinksQuery(fetcher, ws).queryKey });
    },
  });
  return (
    <Card role="region" aria-label={t('mine')}>
      <CardHeader>
        <CardTitle>
          <h2>{t('linkedChats')}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {unlink.error ? <FormAlert>{describe(unlink.error)}</FormAlert> : null}
        {list.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('none')}</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border" aria-label={t('listLabel')}>
            {list.items.map((link) => (
              <li key={link.channel} className="flex flex-wrap items-center gap-2 p-3" data-testid={`link-${link.channel}`}>
                <BrandLogo name={link.channel} />
                <b className="font-medium">{CHANNEL_LABEL[link.channel]}</b>
                <span>{link.display ?? t('linkedChat')}</span>
                <StatusBadge tone={link.blocked ? 'warn' : 'ok'}>{link.blocked ? t(`blocked.${link.channel}.badge`) : t('linked')}</StatusBadge>
                <span className="text-muted-foreground text-xs">{t('since', { at: formatDateTime(format, link.linkedAt) })}</span>
                <Button
                  type="button"
                  variant="destructive"
                  className="ms-auto"
                  disabled={unlink.isPending}
                  loading={unlink.isPending && unlink.variables?.channel === link.channel}
                  aria-label={t('unlinkNamed', { channel: CHANNEL_LABEL[link.channel] })}
                  onClick={() => unlink.mutate({ ws, channel: link.channel })}
                >
                  {t('unlink')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {list.items
          .filter((link) => link.blocked)
          .map((link) => (
            <p key={link.channel} className="text-muted-foreground text-xs">
              {t(`blocked.${link.channel}.hint`)}
            </p>
          ))}
      </CardContent>
    </Card>
  );
}

/** Where to send the code, and how. */
function LinkInstructions({ channel, code, list }: { channel: MemberLinkChannel; code: LinkCode; list: MemberLinkList }) {
  const t = useTranslations('profile.links');
  const command = (text: string) => <code className="font-mono">{text}</code>;
  if (channel === 'telegram') {
    const bot = list.telegram.botUsername;
    return (
      <div className="flex flex-wrap items-center gap-2">
        {code.deepLink ? (
          <a className={buttonVariants()} href={code.deepLink} target="_blank" rel="noreferrer">
            {t('openTelegram')}
          </a>
        ) : null}
        <span className="text-muted-foreground text-xs">
          {bot ? t.rich('sendTo', { bot, code: () => command(`/link ${code.code}`) }) : t.rich('sendToBot', { code: () => command(`/link ${code.code}`) })}
        </span>
      </div>
    );
  }
  if (channel === 'zalo') {
    // Zalo has no link that carries the code: the member sends it by hand.
    const bot = list.zalo.botName;
    return (
      <span className="text-muted-foreground text-xs">
        {bot ? t.rich('sendToZalo', { bot, code: () => command(`/link ${code.code}`) }) : t.rich('sendToZaloBot', { code: () => command(`/link ${code.code}`) })}
      </span>
    );
  }
  const guild = list.discord.guildName;
  return (
    <span className="text-muted-foreground text-xs">
      {guild ? t.rich('runIn', { guild, code: () => command(`/link code:${code.code}`) }) : t.rich('runInServer', { code: () => command(`/link code:${code.code}`) })}
    </span>
  );
}

/** One chat app: ask for a one-time code, show where to send it, notice when the link is made. */
function ChannelSection({ ws, channel }: { ws: string; channel: MemberLinkChannel }) {
  const t = useTranslations('profile.links');
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const canApprove = useCan('draft:approve');
  const [open, setOpen] = useState<OpenCode | null>(null);
  const [justLinked, setJustLinked] = useState(false);
  const now = useNow(open !== null);
  const expired = open !== null && Date.parse(open.code.expiresAt) <= now;
  const { data } = useQuery({ ...memberLinksQuery(fetcher, ws), refetchInterval: open && !expired ? LINK_POLL_MS : false });

  const label = CHANNEL_LABEL[channel];
  const link = data?.items.find((l) => l.channel === channel);
  const linkedNow = open !== null && linkSignature(link) !== open.linkBefore;
  const showCode = open !== null && !expired && !linkedNow;

  useEffect(() => {
    if (!open || !(expired || linkedNow)) return;
    setJustLinked(linkedNow);
    setOpen(null);
  }, [open, expired, linkedNow]);

  const createCode = useMutation({
    mutationFn: ({ ws }: { ws: string; linkBefore: string | null }) => createLinkCode(fetcher, ws, channel),
    onSuccess: (code, { linkBefore }) => {
      setJustLinked(false);
      setOpen({ code, linkBefore });
    },
  });

  if (!data) return null;
  const available = data[channel].available;

  return (
    <Card role="region" aria-label={label}>
      <CardHeader>
        <CardTitle>
          <h2 className="flex items-center gap-2">
            <BrandLogo name={channel} className="size-5" />
            {label}
          </h2>
        </CardTitle>
        {available && canApprove ? <CardDescription>{t(`${channel}.intro`)}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!available ? (
          <Alert variant="info" role="status">
            <InfoIcon aria-hidden />
            <AlertDescription>{t('askAdmin', { channel: label })}</AlertDescription>
          </Alert>
        ) : !canApprove ? (
          <p className="text-muted-foreground text-sm">{t('cannotApprove', { channel: label })}</p>
        ) : (
          <>
            {justLinked && link ? (
              <Alert variant="success" role="status">
                <CircleCheckIcon aria-hidden />
                <AlertDescription>{t(`${channel}.linked`)}</AlertDescription>
              </Alert>
            ) : null}
            {createCode.error ? <FormAlert>{describe(createCode.error)}</FormAlert> : null}
            {showCode ? (
              <div className="bg-muted/40 flex flex-col gap-3 rounded-lg border p-3" data-testid="link-code">
                <span className="text-sm">
                  {t('yourCode')}{' '}
                  <code className="font-mono font-semibold" data-testid="link-code-value">
                    {open.code.code}
                  </code>{' '}
                  <span className="text-muted-foreground text-xs tabular-nums" data-testid="link-code-left">
                    {t('expiresIn', { left: formatLeft(Date.parse(open.code.expiresAt) - now) })}
                  </span>
                </span>
                <LinkInstructions channel={channel} code={open.code} list={data} />
              </div>
            ) : null}
            <div>
              <Button
                type="button"
                variant={showCode ? 'outline' : 'default'}
                loading={createCode.isPending}
                onClick={() => createCode.mutate({ ws, linkBefore: linkSignature(link) })}
              >
                {showCode ? t('newCode') : t('getCode', { channel: label })}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
