'use client';

import { useMutation } from '@tanstack/react-query';

import { authClient, authError, reachAuth } from './auth-client';
import { hardNavigate, loginHref } from './hard-navigate';

/**
 * Sign-out that leaves for `/login` (with a full page load, so no cache of this user stays) only
 * once the hub has ended the session. On failure the session cookie is still valid, so the user
 * stays where they are and sees the error (`mutation.error`) instead of a login page that would
 * let them straight back in.
 */
export function useSignOut(next?: string) {
  return useMutation({
    mutationFn: async () => {
      const { error } = await reachAuth(() => authClient.signOut());
      if (error) throw authError(error, 'Sign-out failed');
    },
    onSuccess: () => {
      // The tab's session storage holds this user's unfinished setup; the next user of the tab must not get it.
      try {
        sessionStorage.clear();
      } catch {
        // Storage disabled: nothing was kept.
      }
      hardNavigate(loginHref(next));
    },
  });
}
