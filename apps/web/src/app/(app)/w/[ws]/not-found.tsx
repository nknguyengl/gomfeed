import { NotFoundState } from '@/components/app/not-found-state';
import { getSessionUserId } from '@/data/session';

/** A setup page whose record does not exist, in the bare setup frame; screens of the app shell have their own. */
export default async function WorkspaceNotFound() {
  const signedIn = (await getSessionUserId()) !== null;
  return <NotFoundState signedIn={signedIn} />;
}
