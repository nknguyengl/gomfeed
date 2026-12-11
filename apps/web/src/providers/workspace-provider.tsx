'use client';

import { createContext, type ReactNode, use } from 'react';

import type { WorkspaceProfile } from '@/lib/workspace-profile';

const WorkspaceContext = createContext<WorkspaceProfile | null>(null);

/** The workspace of `/w/[ws]` and the signed-in member in it, set by the workspace layout. */
export function WorkspaceProvider({ workspace, children }: { workspace: WorkspaceProfile; children: ReactNode }) {
  return <WorkspaceContext value={workspace}>{children}</WorkspaceContext>;
}

/** The workspace on screen, or null on a page outside a workspace (sign-in, the workspace picker). */
export function useOptionalWorkspace(): WorkspaceProfile | null {
  return use(WorkspaceContext);
}

export function useWorkspace(): WorkspaceProfile {
  const workspace = use(WorkspaceContext);
  if (!workspace) throw new Error('useWorkspace needs a WorkspaceProvider (the /w/[ws] layout)');
  return workspace;
}
