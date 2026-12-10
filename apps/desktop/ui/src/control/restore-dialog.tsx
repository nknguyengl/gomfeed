import { type ReactNode, useId, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { fill, useStrings } from '../lib/i18n';

/**
 * Asks once before data is replaced: a backup in the list, a file, or a Docker install's data. It says the
 * data as it is now is backed up first, and asks for the password of a file that has one. The password
 * leaves the dialog with the confirm and is not kept.
 */
export function RestoreDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is restored, as it reads after "Restore". */
  what: string;
  /** What is known about it, under the warning. */
  details?: ReactNode;
  encrypted: boolean;
  onConfirm: (password: string | null) => void;
}) {
  const s = useStrings();
  const b = s.server.backup;
  const id = useId();
  const [password, setPassword] = useState('');

  const close = (open: boolean) => {
    if (!open) setPassword('');
    props.onOpenChange(open);
  };
  const confirm = () => {
    const sent = props.encrypted ? password : null;
    setPassword('');
    props.onOpenChange(false);
    props.onConfirm(sent);
  };

  return (
    <AlertDialog open={props.open} onOpenChange={close}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{fill(b.restoreTitle, { what: props.what })}</AlertDialogTitle>
          <AlertDialogDescription>{b.restoreBody}</AlertDialogDescription>
        </AlertDialogHeader>
        {props.details && <div className="flex flex-col gap-1 text-sm text-muted-foreground">{props.details}</div>}
        {props.encrypted && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-password`} className="text-sm font-medium">
              {b.restorePassword}
            </label>
            <Input
              id={`${id}-password`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && password) confirm();
              }}
            />
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{s.server.cancel}</AlertDialogCancel>
          <AlertDialogAction disabled={props.encrypted && !password} onClick={confirm}>
            {b.restore}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
