'use client';

import type { AccountAlertEvent } from '@gomfeed/contracts';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { createContext, type ReactNode, use, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { isDeletingHere } from '@/lib/deleted-here';
import { currentPath, hardNavigate, loginHref } from '@/lib/hard-navigate';
import { APP_HOME } from '@/lib/safe-next';
import { type StreamStatus, useHubEvents } from '@/lib/use-hub-events';

export type AccountAlert = Pick<AccountAlertEvent, 'accountId' | 'alert'>;

/** Adds `alert` unless the same alert of the same account is already shown. */
export const addAccountAlert = (list: readonly AccountAlert[], alert: AccountAlert): readonly AccountAlert[] =>
  list.some((a) => a.accountId === alert.accountId && a.alert === alert.alert) ? list : [...list, { accountId: alert.accountId, alert: alert.alert }];

export interface HubEventsValue {
  status: StreamStatus;
  /** Account alerts this tab received; each stays until dismissed. */
  alerts: readonly AccountAlert[];
  dismiss: (alert: AccountAlert) => void;
}

/** Read through `useHubEventsState`; a page without a hub to stream from provides a fixed value. */
export const HubEventsContext = createContext<HubEventsValue | null>(null);

/**
 * The workspace's event stream for this tab, opened by the workspace layout. Removed from the
 * workspace: back to the list. The workspace deleted: told so (unless this tab deleted it), then
 * home, which opens another workspace or the list. Signed out (another tab, an expired session): sign in again with a
 * full load, which drops this user's cache.
 */
export function HubEventsProvider({ ws, userId, children }: { ws: string; userId: string; children: ReactNode }) {
  const router = useRouter();
  const t = useTranslations('shell');
  const [alerts, setAlerts] = useState<readonly AccountAlert[]>([]);
  const status = useHubEvents(ws, userId, {
    onRemoved: () => router.replace('/select-workspace'),
    onSignedOut: () => hardNavigate(loginHref(currentPath())),
    onDeleted: () => {
      if (!isDeletingHere(ws)) toast(t('workspaceDeleted'));
      router.replace(APP_HOME);
    },
    onAccountAlert: (event) => setAlerts((list) => addAccountAlert(list, event)),
  });
  const value = useMemo<HubEventsValue>(
    () => ({
      status,
      alerts,
      dismiss: (alert) => setAlerts((list) => list.filter((a) => a.accountId !== alert.accountId || a.alert !== alert.alert)),
    }),
    [status, alerts],
  );
  return <HubEventsContext value={value}>{children}</HubEventsContext>;
}

export function useHubEventsState(): HubEventsValue {
  const value = use(HubEventsContext);
  if (!value) throw new Error('useHubEventsState needs a HubEventsProvider (the /w/[ws] layout)');
  return value;
}
