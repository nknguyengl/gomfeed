import { NotFoundState } from '@/components/app/not-found-state';
import { getSessionUserId } from '@/data/session';

/** Any path outside the app, or a workspace id that does not exist. */
export default async function NotFound() {
  const signedIn = (await getSessionUserId()) !== null;
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <NotFoundState signedIn={signedIn} />
    </main>
  );
}
