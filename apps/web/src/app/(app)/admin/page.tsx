import { redirect } from 'next/navigation';

import { requireSystemAdmin } from '@/data/session';

/** The back office opens on its signal room. */
export default async function AdminHomePage() {
  await requireSystemAdmin();
  redirect('/admin/signals');
}
