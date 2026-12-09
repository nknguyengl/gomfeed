'use client';

import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useHubFetcher } from '@/data/data-source-context';
import { membersQuery } from '@/data/queries';

export interface MemberOption {
  id: string;
  name: string;
}

export interface WorkspaceMembers {
  /** Members of the workspace by name; empty until the list has loaded. */
  options: readonly MemberOption[];
  loaded: boolean;
  /** Name of a member id; null for an id no longer in the workspace or before the list loads. */
  nameOf: (memberId: string) => string | null;
}

/** The workspace's members as leads refer to them: by member id, not user id. */
export function useWorkspaceMembers(ws: string): WorkspaceMembers {
  const { data } = useQuery(membersQuery(useHubFetcher(), ws));
  return useMemo(() => {
    const options = (data?.members ?? [])
      .map((m) => ({ id: m.id, name: m.user.name || m.user.email }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const byId = new Map<string, string>(options.map((m) => [m.id, m.name]));
    return { options, loaded: data !== undefined, nameOf: (memberId: string) => byId.get(memberId) ?? null };
  }, [data]);
}
