import { NotFoundState } from '@/components/app/not-found-state';
import { getSessionUserId } from '@/data/session';

/** A record inside a workspace screen that does not exist; the app shell stays around it. */
export default async function AppNotFound() {
  const signedIn = (await getSessionUserId()) !== null;
  return <NotFoundState signedIn={signedIn} />;
}
