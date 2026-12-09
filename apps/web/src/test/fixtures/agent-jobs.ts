import { AgentJobSummary } from '@gomfeed/contracts';

import { ACCOUNT_ID } from './accounts';
import { AGENT_ID } from './agents';
import { ago, fixtureId, ID_PREFIX } from './workspace';

/** Job ids above the runs' and the leads' ranges, so no fixture shares one. */
const jobId = (n: number) => fixtureId(ID_PREFIX.job, 9000 + n);

/** Recent jobs, newest first, in every state the table tells apart. */
export const AGENT_JOBS: { items: AgentJobSummary[] } = {
  items: AgentJobSummary.array().parse([
    { id: jobId(1), kind: 'read.feed', state: 'queued', agentId: AGENT_ID.macMini1, profile: 'facebook-sales', socialAccountId: ACCOUNT_ID.facebookSales, attempt: 0, error: null, rowCount: null, createdAt: ago(0.2), finishedAt: null },
    { id: jobId(2), kind: 'write.comment', state: 'started', agentId: AGENT_ID.macMini1, profile: 'x-ops', socialAccountId: ACCOUNT_ID.xOps, attempt: 1, error: null, rowCount: null, createdAt: ago(1), finishedAt: null },
    { id: jobId(3), kind: 'read.feed', state: 'succeeded', agentId: AGENT_ID.macMini1, profile: 'reddit-main', socialAccountId: ACCOUNT_ID.redditMain, attempt: 1, error: null, rowCount: 18, createdAt: ago(12), finishedAt: ago(11) },
    {
      id: jobId(4),
      kind: 'read.feed',
      state: 'failed',
      agentId: AGENT_ID.macMini2,
      profile: 'instagram-studio',
      socialAccountId: ACCOUNT_ID.instagramStudio,
      attempt: 3,
      error: { code: 'NEED_LOGIN', message: 'The profile is signed out of Instagram.' },
      rowCount: null,
      createdAt: ago(40),
      finishedAt: ago(38),
    },
    { id: jobId(5), kind: 'write.comment', state: 'unknown', agentId: AGENT_ID.macMini1, profile: 'facebook-sales', socialAccountId: ACCOUNT_ID.facebookSales, attempt: 1, error: null, rowCount: null, createdAt: ago(90), finishedAt: ago(88) },
    { id: jobId(6), kind: 'read.replies', state: 'cancelled', agentId: AGENT_ID.oldLaptop, profile: 'facebook-hiring', socialAccountId: null, attempt: 0, error: null, rowCount: null, createdAt: ago(60 * 24 * 29), finishedAt: ago(60 * 24 * 29) },
  ]),
};

/** What `POST /agents/enrollments` answers; the token is a fake one, never a real secret. */
export const ENROLLMENT = {
  id: fixtureId('e1000000', 1),
  token: 'enr_test_token_not_a_secret',
  expiresAt: '2030-01-01T00:00:00.000Z',
  command: 'gomfeed login --url http://127.0.0.1:3100 --token',
};

/** What `POST /agents/cli-authorizations` answers: a fake one-time code in the contract's shape. */
export const CLI_AUTHORIZATION = {
  code: 'c'.repeat(43),
  expiresAt: '2030-01-01T00:00:00.000Z',
};
