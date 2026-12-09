'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { FormAlert } from '@/components/app/form-alert';
import { Badge } from '@/components/reui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { isHubError } from '@/data/hub/errors';
import { workspaceAuth } from '@/lib/auth-client';
import { useDescribeError } from '@/lib/describe-error';
import { APP_HOME } from '@/lib/safe-next';

import { AuthCard } from './auth-card';
import { SignOutButton } from './sign-out-button';

const LINK_CLASS = 'text-link text-sm font-medium underline-offset-4 hover:underline';

/** The hub's roles, as `shell.role` names them; anything else is shown as the hub wrote it. */
const ROLES = new Set(['owner', 'admin', 'operator', 'viewer']);

/**
 * The invitation for the signed-in user, to accept or decline; the hub checks it is addressed to
 * them. One that is missing, expired or for someone else offers another account instead.
 */
export function AcceptInvitation({ invitationId, email }: { invitationId: string; email: string }) {
  const t = useTranslations();
  const describe = useDescribeError();
  const router = useRouter();
  const queryClient = useQueryClient();
  const invitation = useQuery({
    queryKey: ['invitation', invitationId],
    queryFn: () => workspaceAuth.getInvitation(invitationId),
    retry: false,
  });
  const accept = useMutation({
    mutationFn: () => workspaceAuth.acceptInvitation(invitationId),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      router.push(`/w/${result.member.organizationId}`);
    },
  });
  const decline = useMutation({
    mutationFn: () => workspaceAuth.rejectInvitation(invitationId),
    onSuccess: () => router.push(APP_HOME),
  });
  const busy = accept.isPending || decline.isPending || accept.isSuccess || decline.isSuccess;
  const missing = isHubError(invitation.error, 'NOT_FOUND') || isHubError(invitation.error, 'BAD_INPUT');
  const role = invitation.data?.role ?? '';

  return (
    <AuthCard
      title={t('auth.invite.title')}
      footer={invitation.data ? <p>{t('auth.invite.signedInAs', { email })}</p> : undefined}
    >
      {invitation.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <span role="status" className="sr-only">
            {t('auth.invite.loading')}
          </span>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : null}
      {invitation.error ? (
        <>
          <FormAlert>{missing ? t('auth.invite.missing') : describe(invitation.error)}</FormAlert>
          <p className="text-muted-foreground text-sm">{t('auth.invite.signedInAs', { email })}</p>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SignOutButton next={`/invite/${encodeURIComponent(invitationId)}`} label={t('auth.invite.otherAccount')} />
            <Link href={APP_HOME} className={LINK_CLASS}>
              {t('auth.invite.myWorkspaces')}
            </Link>
          </div>
        </>
      ) : null}
      {invitation.data ? (
        <>
          <p className="text-sm">
            {t.rich('auth.invite.body', {
              inviter: invitation.data.inviterEmail,
              workspace: invitation.data.organizationName,
              roleName: ROLES.has(role) ? t(`shell.role.${role as 'owner'}`) : role,
              role: (chunks) => <Badge variant="secondary">{chunks}</Badge>,
              b: (chunks) => <b>{chunks}</b>,
            })}
          </p>
          {accept.error ? <FormAlert>{describe(accept.error)}</FormAlert> : null}
          {decline.error ? <FormAlert>{describe(decline.error)}</FormAlert> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={busy} loading={decline.isPending || decline.isSuccess} onClick={() => decline.mutate()}>
              {t('auth.invite.decline')}
            </Button>
            <Button disabled={busy} loading={accept.isPending || accept.isSuccess} onClick={() => accept.mutate()}>
              {t('auth.invite.accept')}
            </Button>
          </div>
        </>
      ) : null}
    </AuthCard>
  );
}
