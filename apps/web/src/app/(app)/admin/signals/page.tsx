import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { requireSystemAdmin } from '@/data/session';
import { SignalRoomScreen } from '@/features/admin/signals/signal-room-screen';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.signals');
  return { title: t('title') };
}

/**
 * The signal room. The browser reads the snapshot itself, once its stream is open, so no signal
 * falls between the two reads; the server only checks the admin.
 */
export default async function AdminSignalsPage() {
  await requireSystemAdmin();
  return <SignalRoomScreen />;
}
