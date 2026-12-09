import { CircleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { Alert, AlertDescription } from '@/components/reui/alert';

/** Why a form or an action did not go through, above its fields; announced when it appears. */
export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <Alert variant="destructive" role="alert">
      <CircleAlertIcon aria-hidden />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
