import { ForbiddenState } from '@/components/app/route-error';

/** A page the signed-in user may not open, outside a workspace. */
export default function Forbidden() {
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-lg flex-col justify-center p-6">
      <ForbiddenState />
    </main>
  );
}
