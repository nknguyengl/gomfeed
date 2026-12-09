import { ForbiddenState } from '@/components/app/route-error';

/** A setup page the role does not open, in the bare setup frame; screens of the app shell have their own. */
export default function WorkspaceForbidden() {
  return <ForbiddenState />;
}
