import { NotFoundState } from '@/components/app/not-found-state';
import { getSessionUserId } from '@/data/session';

/** A back-office record that does not exist; the back office stays around it. */
export default async function AdminNotFound() {
  const signedIn = (await getSessionUserId()) !== null;
  return <NotFoundState signedIn={signedIn} />;
}
