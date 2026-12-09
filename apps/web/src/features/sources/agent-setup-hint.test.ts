import type { AgentSummary } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { AGENT_LIST } from '@/test/fixtures/agents';

import { agentSetupState } from './agent-setup-hint';

const [online] = AGENT_LIST.items.filter((agent) => agent.status === 'online') as [AgentSummary];
const revoked = AGENT_LIST.items.filter((agent) => agent.status === 'revoked');

describe('agentSetupState', () => {
  it('asks for a computer when the workspace has none, revoked ones not counted', () => {
    expect(agentSetupState([])).toEqual({ kind: 'none' });
    expect(revoked.length).toBeGreaterThan(0);
    expect(agentSetupState(revoked)).toEqual({ kind: 'none' });
  });

  it('names the computer seen last when none is online', () => {
    const older = { ...online, id: AGENT_LIST.items[1]!.id, hostname: 'older', status: 'offline' as const, lastSeenAt: '2026-12-01T00:00:00.000Z' };
    const newer = { ...online, hostname: 'newer', status: 'offline' as const, lastSeenAt: '2026-12-06T00:00:00.000Z' };
    const never = { ...online, hostname: 'never', status: 'offline' as const, lastSeenAt: null };
    expect(agentSetupState([never, older, newer, ...revoked])).toEqual({ kind: 'offline', agent: newer });
  });

  it('asks only for the account once a computer is online', () => {
    expect(agentSetupState(AGENT_LIST.items)).toEqual({ kind: 'ready' });
  });
});
