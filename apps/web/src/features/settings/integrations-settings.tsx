'use client';

import {
  type DiscordBotStatus,
  DiscordBotToken,
  type DiscordIntegration,
  DiscordSnowflake,
  type ErrorCode,
  type TelegramBotStatus,
  TelegramBotToken,
  type TelegramIntegration,
  type ZaloBotStatus,
  ZaloBotToken,
  type ZaloIntegration,
} from '@gomfeed/contracts';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { BrandLogo, type BrandName } from '@gomfeed/web-kit/brand-logo';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { QueryState } from '@/components/app/query-state';
import { SecretField } from '@/components/app/secret-field';
import { StatusBadge, type StatusTone } from '@/components/app/status-badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useHubFetcher } from '@/data/data-source-context';
import type { HubFetcher } from '@/data/hub/fetcher';
import {
  removeDiscordIntegration,
  removeTelegramIntegration,
  removeZaloIntegration,
  saveDiscordIntegration,
  saveTelegramIntegration,
  saveZaloIntegration,
} from '@/data/hub/integrations';
import { discordIntegrationQuery, memberLinksQuery, telegramIntegrationQuery, zaloIntegrationQuery } from '@/data/queries';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { BOT_STATUS_TONE, SWITCH_TONE } from '@/lib/status-tone';
import { UserFacingError } from '@/lib/user-facing-error';

type StatusKey = 'running' | 'tokenRejected' | 'quota' | 'telegram.conflict' | 'discord.noGuild';

const TELEGRAM_STATUS: Record<TelegramBotStatus, StatusKey> = { ok: 'running', unauthorized: 'tokenRejected', conflict: 'telegram.conflict' };

const DISCORD_STATUS: Record<DiscordBotStatus, StatusKey> = { ok: 'running', unauthorized: 'tokenRejected', no_guild: 'discord.noGuild' };

const ZALO_STATUS: Record<ZaloBotStatus, StatusKey> = { ok: 'running', unauthorized: 'tokenRejected', quota: 'quota' };

/** The bot failures with a sentence of their own; any other code gets the general one. */
const BOT_ERROR_KEYS = ['NEED_SETUP', 'CONFLICT', 'RATE_LIMITED', 'UNREACHABLE', 'FORBIDDEN', 'UPSTREAM_BROKEN'] as const;
type BotErrorCode = (typeof BOT_ERROR_KEYS)[number];

const isBotErrorCode = (code: ErrorCode): code is BotErrorCode => (BOT_ERROR_KEYS as readonly ErrorCode[]).includes(code);

/**
 * Which sentence a bot's last failure gets. A failure recorded before codes has none: a refused
 * token still reads as one by the bot's status, anything else as the general sentence.
 */
function botErrorKey(code: ErrorCode | null, status: string | null): BotErrorCode | 'other' {
  if (code === null) return status === 'unauthorized' ? 'NEED_SETUP' : 'other';
  return isBotErrorCode(code) ? code : 'other';
}

/** A bot's last failure in plain words; the platform's own message only under "Details". */
function BotErrorAlert({ platform, bot }: { platform: string; bot: { status: string | null; lastError: string | null; lastErrorCode: ErrorCode | null } }) {
  const t = useTranslations('settings.integrations.botError');
  if (!bot.lastError) return null;
  return (
    <FormAlert details={{ ...(bot.lastErrorCode ? { code: bot.lastErrorCode } : {}), detail: bot.lastError }}>
      {t(botErrorKey(bot.lastErrorCode, bot.status), { platform })}
    </FormAlert>
  );
}

/** A new or removed bot also drops or changes every member's link of that channel. */
const refreshLinks = (qc: QueryClient, fetcher: HubFetcher, ws: string) => qc.invalidateQueries({ queryKey: memberLinksQuery(fetcher, ws).queryKey }, { cancelRefetch: false });

/** The bots of the workspace. The page is only served to members with `secret:manage`. */
export function IntegrationsSettings({ ws }: { ws: string }) {
  return (
    <div className="flex flex-col gap-6">
      <TelegramCard ws={ws} />
      <DiscordCard ws={ws} />
      <ZaloCard ws={ws} />
    </div>
  );
}

/** The step-by-step guide for creating each bot lives in the user docs. */
const GUIDE_HREF = '/docs/approvals';
const LINK_CLASS = 'text-link w-fit font-medium underline-offset-4 hover:underline';

function BotCard({ name, logo, region, description, children }: { name: string; logo: BrandName; region: string; description: string; children: ReactNode }) {
  const t = useTranslations('settings.integrations');
  return (
    <Card role="region" aria-label={region}>
      <CardHeader>
        <CardTitle>
          <h2 className="flex items-center gap-2">
            <BrandLogo name={logo} className="size-5" />
            {name}
          </h2>
        </CardTitle>
        <CardDescription className="flex flex-col gap-1">
          <span>{description}</span>
          <a href={GUIDE_HREF} target="_blank" rel="noopener" className={LINK_CLASS}>
            {t('guide')}
          </a>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  );
}

/** `name` is shown as it is (a Zalo display name); `username` gets an `@`. */
function BotLine({
  testId,
  username,
  name,
  status,
  children,
}: {
  testId: string;
  username?: string | null;
  name?: string | null;
  status: [StatusKey, StatusTone] | null;
  children?: ReactNode;
}) {
  const t = useTranslations('settings.integrations');
  const [label, tone] = status ?? (['notConnected', SWITCH_TONE.off] as const);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testId}>
      <b className="font-medium">{name ?? (username ? `@${username}` : t('bot'))}</b>
      <span data-testid={`${testId}-status`}>
        <StatusBadge tone={tone}>{t(label)}</StatusBadge>
      </span>
      {children}
    </div>
  );
}

/** Asks before removing a bot; shows why the hub refused, and forgets that refusal when closed. */
function DisconnectButton({ title, body, pending, error, onConfirm, onClose }: { title: string; body: string; pending: boolean; error: unknown; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const t = useTranslations('settings.integrations');
  const describe = useDescribeError();
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Button type="button" variant="destructive" onClick={() => setOpen(true)} loading={pending}>
        {t('disconnect')}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) onClose();
        }}
        title={title}
        description={body}
        confirmLabel={t('disconnect')}
        danger
        pending={pending}
        error={error ? describe(error) : null} errorDetails={errorDetailsOf(error)}
        // Closed once the bot is gone; a refusal stays in the dialog.
        onConfirm={() => void onConfirm().then(() => setOpen(false), () => undefined)}
      />
    </div>
  );
}

function TelegramCard({ ws }: { ws: string }) {
  const t = useTranslations('settings.integrations');
  const fetcher = useHubFetcher();
  const query = useQuery(telegramIntegrationQuery(fetcher, ws));
  return (
    <QueryState query={query} errorTitle={t('loadFailed')}>
      {(bot) => <TelegramBot ws={ws} bot={bot} />}
    </QueryState>
  );
}

function TelegramBot({ ws, bot }: { ws: string; bot: TelegramIntegration }) {
  const t = useTranslations('settings.integrations');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  // The token rides in the mutation's variables: not kept once the call is over.
  const put = useMutation({
    gcTime: 0,
    mutationFn: ({ ws, token }: { ws: string; token: string }) => saveTelegramIntegration(fetcher, ws, { token }),
    onSuccess: (saved, { ws }) => {
      qc.setQueryData(telegramIntegrationQuery(fetcher, ws).queryKey, saved);
      void refreshLinks(qc, fetcher, ws);
      toast(t('telegram.saved'));
    },
  });
  const remove = useMutation({
    mutationFn: ({ ws }: { ws: string }) => removeTelegramIntegration(fetcher, ws),
    onSuccess: (_data, { ws }) => {
      void qc.invalidateQueries({ queryKey: telegramIntegrationQuery(fetcher, ws).queryKey }, { cancelRefetch: false });
      void refreshLinks(qc, fetcher, ws);
      toast(t('telegram.removed'));
    },
  });

  const save = async (value: string) => {
    const token = TelegramBotToken.safeParse(value.trim());
    // A thrown error is shown by the field, which has already cleared the input.
    if (!token.success) throw new UserFacingError(t('tokenInvalid'));
    try {
      await put.mutateAsync({ ws, token: token.data });
    } finally {
      put.reset();
    }
  };

  return (
    <BotCard name="Telegram" logo="telegram" region={t('telegram.region')} description={t('telegram.description')}>
      {bot.configured ? <BotLine testId="telegram-bot" username={bot.botUsername} status={bot.status ? [TELEGRAM_STATUS[bot.status], BOT_STATUS_TONE[bot.status]] : null} /> : null}
      {bot.configured ? <BotErrorAlert platform="Telegram" bot={bot} /> : null}
      <SecretField
        label={t('tokenLabel')}
        status={{ configured: bot.configured, last4: bot.tokenLast4, updatedAt: bot.updatedAt }}
        disabled={put.isPending || remove.isPending}
        onSave={save}
      />
      {bot.configured ? (
        <DisconnectButton
          title={t('telegram.confirmTitle')}
          body={t('telegram.confirmBody')}
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutateAsync({ ws })}
          onClose={() => remove.reset()}
        />
      ) : null}
    </BotCard>
  );
}

function DiscordCard({ ws }: { ws: string }) {
  const t = useTranslations('settings.integrations');
  const fetcher = useHubFetcher();
  const query = useQuery(discordIntegrationQuery(fetcher, ws));
  return (
    <QueryState query={query} errorTitle={t('loadFailed')}>
      {(bot) => <DiscordBot ws={ws} bot={bot} />}
    </QueryState>
  );
}

function DiscordBot({ ws, bot }: { ws: string; bot: DiscordIntegration }) {
  const t = useTranslations('settings.integrations');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const [guildId, setGuildId] = useState(bot.guildId ?? '');
  const put = useMutation({
    gcTime: 0,
    mutationFn: ({ ws, token, guildId }: { ws: string; token: string; guildId: string }) => saveDiscordIntegration(fetcher, ws, { token, guildId }),
    onSuccess: (saved, { ws }) => {
      qc.setQueryData(discordIntegrationQuery(fetcher, ws).queryKey, saved);
      void refreshLinks(qc, fetcher, ws);
      toast(t('discord.saved'));
    },
  });
  const remove = useMutation({
    mutationFn: ({ ws }: { ws: string }) => removeDiscordIntegration(fetcher, ws),
    onSuccess: (_data, { ws }) => {
      setGuildId('');
      void qc.invalidateQueries({ queryKey: discordIntegrationQuery(fetcher, ws).queryKey }, { cancelRefetch: false });
      void refreshLinks(qc, fetcher, ws);
      toast(t('discord.removed'));
    },
  });

  const save = async (value: string) => {
    // A thrown error is shown by the token field, which has already cleared the input.
    const guild = DiscordSnowflake.safeParse(guildId.trim());
    if (!guild.success) throw new UserFacingError(t('discord.guildInvalid'));
    const token = DiscordBotToken.safeParse(value.trim());
    if (!token.success) throw new UserFacingError(t('tokenInvalid'));
    try {
      await put.mutateAsync({ ws, token: token.data, guildId: guild.data });
    } finally {
      put.reset();
    }
  };
  const busy = put.isPending || remove.isPending;

  return (
    <BotCard name="Discord" logo="discord" region={t('discord.region')} description={t('discord.description')}>
      {bot.configured ? (
        <BotLine testId="discord-bot" username={bot.botUsername} status={bot.status ? [DISCORD_STATUS[bot.status], BOT_STATUS_TONE[bot.status]] : null}>
          {bot.guildName ? <span className="text-muted-foreground text-xs">{t('discord.inGuild', { guild: bot.guildName })}</span> : null}
        </BotLine>
      ) : null}
      {bot.configured && bot.status === 'no_guild' ? (
        <div className="flex flex-col items-start gap-2">
          <span className="text-muted-foreground text-xs">{t('discord.notInGuildHint')}</span>
          {bot.inviteUrl ? (
            <a className={buttonVariants()} href={bot.inviteUrl} target="_blank" rel="noreferrer">
              {t('discord.invite')}
            </a>
          ) : null}
        </div>
      ) : null}
      {bot.configured ? <BotErrorAlert platform="Discord" bot={bot} /> : null}
      <FormField label={t('discord.guildId')}>
        {(control) => (
          <Input
            {...control}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder="123456789012345678"
            value={guildId}
            disabled={busy}
            onChange={(e) => setGuildId(e.target.value)}
          />
        )}
      </FormField>
      <SecretField label={t('tokenLabel')} status={{ configured: bot.configured, last4: bot.tokenLast4, updatedAt: bot.updatedAt }} disabled={busy} onSave={save} />
      {bot.configured ? (
        <DisconnectButton
          title={t('discord.confirmTitle')}
          body={t('discord.confirmBody')}
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutateAsync({ ws })}
          onClose={() => remove.reset()}
        />
      ) : null}
    </BotCard>
  );
}

function ZaloCard({ ws }: { ws: string }) {
  const t = useTranslations('settings.integrations');
  const fetcher = useHubFetcher();
  const query = useQuery(zaloIntegrationQuery(fetcher, ws));
  return (
    <QueryState query={query} errorTitle={t('loadFailed')}>
      {(bot) => <ZaloBot ws={ws} bot={bot} />}
    </QueryState>
  );
}

/** Zalo only notifies: no card is approved there, so the bot needs a token and nothing else. */
function ZaloBot({ ws, bot }: { ws: string; bot: ZaloIntegration }) {
  const t = useTranslations('settings.integrations');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  // The token rides in the mutation's variables: not kept once the call is over.
  const put = useMutation({
    gcTime: 0,
    mutationFn: ({ ws, token }: { ws: string; token: string }) => saveZaloIntegration(fetcher, ws, { token }),
    onSuccess: (saved, { ws }) => {
      qc.setQueryData(zaloIntegrationQuery(fetcher, ws).queryKey, saved);
      void refreshLinks(qc, fetcher, ws);
      toast(t('zalo.saved'));
    },
  });
  const remove = useMutation({
    mutationFn: ({ ws }: { ws: string }) => removeZaloIntegration(fetcher, ws),
    onSuccess: (_data, { ws }) => {
      void qc.invalidateQueries({ queryKey: zaloIntegrationQuery(fetcher, ws).queryKey }, { cancelRefetch: false });
      void refreshLinks(qc, fetcher, ws);
      toast(t('zalo.removed'));
    },
  });

  const save = async (value: string) => {
    const token = ZaloBotToken.safeParse(value.trim());
    // A thrown error is shown by the field, which has already cleared the input.
    if (!token.success) throw new UserFacingError(t('tokenInvalid'));
    try {
      await put.mutateAsync({ ws, token: token.data });
    } finally {
      put.reset();
    }
  };

  return (
    <BotCard name="Zalo" logo="zalo" region={t('zalo.region')} description={t('zalo.description')}>
      <p className="text-muted-foreground text-xs">{t('zalo.limits')}</p>
      {bot.configured ? <BotLine testId="zalo-bot" name={bot.botName} status={bot.status ? [ZALO_STATUS[bot.status], BOT_STATUS_TONE[bot.status]] : null} /> : null}
      {bot.configured && bot.status === 'quota' ? <span className="text-muted-foreground text-xs">{t('zalo.quotaHint')}</span> : null}
      {bot.configured ? <BotErrorAlert platform="Zalo" bot={bot} /> : null}
      <SecretField
        label={t('tokenLabel')}
        status={{ configured: bot.configured, last4: bot.tokenLast4, updatedAt: bot.updatedAt }}
        disabled={put.isPending || remove.isPending}
        onSave={save}
      />
      {bot.configured ? (
        <DisconnectButton
          title={t('zalo.confirmTitle')}
          body={t('zalo.confirmBody')}
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutateAsync({ ws })}
          onClose={() => remove.reset()}
        />
      ) : null}
    </BotCard>
  );
}
