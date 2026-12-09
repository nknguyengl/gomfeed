import { PostAccountList } from '@gomfeed/contracts';

import type { MemberRows } from '@/data/hub/members';
import { TEST_ME } from '@/test/workspace';

import { ACCOUNT_LIST } from './accounts';
import { ago, ME, TEAMMATE, TEAMMATE_USER } from './workspace';

/** The signed-in owner and the teammate who holds one lead, as better-auth lists them. */
export const MEMBER_ROWS: MemberRows = {
  members: [
    { id: ME, userId: TEST_ME.user.id, role: 'owner', createdAt: ago(60 * 24 * 30), user: { name: TEST_ME.user.name, email: TEST_ME.user.email } },
    { id: TEAMMATE, userId: TEAMMATE_USER, role: 'operator', createdAt: ago(60 * 24 * 12), user: { name: 'Lê Quốc Huy', email: 'huy@example.com' } },
  ],
};

/** The teammate's name as the member list gives it. */
export const TEAMMATE_NAME = 'Lê Quốc Huy';

/** Every account of the workspace, as an owner may post with any of them. */
export const POST_ACCOUNTS: PostAccountList = PostAccountList.parse({
  items: ACCOUNT_LIST.items.map((account) => ({
    id: account.id,
    platform: account.platform,
    handle: account.handle,
    label: account.label,
    via: account.grants.includes(ME) ? 'grant' : 'admin',
  })),
});
