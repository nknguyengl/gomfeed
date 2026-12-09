import { LeadId } from '@gomfeed/contracts';
import { notFound, redirect, unstable_rethrow } from 'next/navigation';

import { isHubError } from '@/data/hub/errors';
import { getLead } from '@/data/hub/leads';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { requirePermission } from '@/data/session';

/**
 * A lead's own link opens the leads screen with that lead picked. An id that is not a lead id, or
 * a lead the hub does not have in this workspace, is a 404; any other failed read still opens the
 * screen, which reads the lead again and shows the error there.
 */
export default async function LeadPage({ params }: PageProps<'/w/[ws]/leads/[leadId]'>) {
  const { ws, leadId } = await params;
  if (!LeadId.safeParse(leadId).success) notFound();
  const id = leadId.toLowerCase();
  // The layout's check does not run again on client navigation, so the page checks too.
  await requirePermission(ws, 'lead:read');
  try {
    await getLead(serverFetcher, ws, id);
  } catch (error) {
    unstable_rethrow(error);
    if (isHubError(error, 'NOT_FOUND')) notFound();
  }
  redirect(`/w/${ws}/leads?lead=${id}`);
}
