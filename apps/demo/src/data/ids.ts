import { MemberId, UserId, WorkspaceId } from '@gomfeed/contracts';

/** A fixed id: `kind` tells what it names, `n` which one. Sample ids never change, so a link into the demo keeps working. */
export const sampleId = (kind: string, n: number) => `${kind.padEnd(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export const DEMO_WORKSPACE_ID = WorkspaceId.parse('de300000-0000-4000-8000-000000000001');
export const DEMO_USER_ID = UserId.parse(sampleId('c0', 1));
export const TEAMMATE_USER_ID = UserId.parse(sampleId('c0', 2));
/** The visitor, as a member of the sample workspace. */
export const ME = MemberId.parse(sampleId('e0', 1));
export const TEAMMATE = MemberId.parse(sampleId('e0', 2));
