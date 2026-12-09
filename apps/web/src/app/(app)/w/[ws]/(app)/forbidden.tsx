import { ForbiddenState } from '@/components/app/route-error';

/** A workspace screen the role does not open; the app shell stays around it. */
export default function AppForbidden() {
  return <ForbiddenState />;
}
