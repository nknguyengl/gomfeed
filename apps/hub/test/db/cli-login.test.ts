// `gomfeed login` through the browser: the member approves a machine, the CLI trades code + PKCE
// verifier for an enrollment token, then enrolls as usual.
import { createHash, randomBytes } from 'node:crypto';
import { CliAuthorizationCreated, CliExchangeResponse, EnrollResponse } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

let hub: TestHub;
let systemPool: pg.Pool;

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_AGENT_AUTH_LIMIT_PER_MINUTE: '1000' } });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function newWorkspace(label: string) {
  const owner = await signUp(hub, label);
  return { owner, id: await createWorkspace(owner.browser, label) };
}

async function addMember(owner: SignedUp, workspaceId: string, label: string, role: string): Promise<SignedUp> {
  const member = await signUp(hub, label);
  expect((await owner.browser.post('/api/auth/organization/invite-member', { email: member.email, role, organizationId: workspaceId })).status).toBe(200);
  const { rows } = await systemPool.query<{ id: string }>(`select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`, [
    workspaceId,
    member.email,
  ]);
  expect((await member.browser.post('/api/auth/organization/accept-invitation', { invitationId: rows[0]!.id })).status).toBe(200);
  return member;
}

const authorize = (who: SignedUp, workspaceId: string, challenge: string) =>
  who.browser.post(`/api/w/${workspaceId}/agents/cli-authorizations`, { challenge, hostname: 'mac-1', os: 'darwin' });

async function approved(who: SignedUp, workspaceId: string) {
  const keys = pkce();
  const res = await authorize(who, workspaceId, keys.challenge);
  expect(res.status).toBe(201);
  expect(res.headers.get('cache-control')).toBe('no-store');
  return { ...keys, code: CliAuthorizationCreated.parse(await res.json()).code };
}

const exchange = (code: string, verifier: string) =>
  fetch(new URL('/agent/v1/cli-exchange', hub.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, verifier }),
  });

describe('browser login for gomfeed', () => {
  it('trades an approved code and its verifier, once, for a token that enrolls an agent the approver owns', async () => {
    const ws = await newWorkspace('cli-login');
    const { code, verifier } = await approved(ws.owner, ws.id);
    const { rows: stored } = await systemPool.query(`select code_hash, owner_user_id from agent_cli_authorizations where workspace_id = $1`, [ws.id]);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(code);

    const res = await exchange(code, verifier);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { token } = CliExchangeResponse.parse(await res.json());
    expect((await exchange(code, verifier)).status).toBe(401);

    const enrolled = await fetch(new URL('/agent/v1/enroll', hub.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, hostname: 'mac-1', os: 'darwin', version: '0.2.0', profiles: ['Default'] }),
    });
    expect(enrolled.status).toBe(200);
    const { agentId } = EnrollResponse.parse(await enrolled.json());
    const { rows: agent } = await systemPool.query<{ owner_user_id: string }>(`select owner_user_id from agents where id = $1`, [agentId]);
    expect(agent[0]!.owner_user_id).toBe(stored[0].owner_user_id);
    const { rows: audit } = await systemPool.query<{ action: string }>(`select action from audit_log where workspace_id = $1 order by at`, [ws.id]);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['agent.cli_authorized', 'agent.enrollment_created', 'agent.enrolled']));
  });

  it('burns the code on a wrong verifier, and refuses an expired or unknown code', async () => {
    const ws = await newWorkspace('cli-login-bad');
    const first = await approved(ws.owner, ws.id);
    expect((await exchange(first.code, pkce().verifier)).status).toBe(401);
    expect((await exchange(first.code, first.verifier)).status).toBe(401);

    const late = await approved(ws.owner, ws.id);
    await systemPool.query(`update agent_cli_authorizations set expires_at = now() - interval '1 second' where workspace_id = $1 and used_at is null`, [ws.id]);
    expect((await exchange(late.code, late.verifier)).status).toBe(401);
    expect((await exchange(randomBytes(32).toString('base64url'), late.verifier)).status).toBe(401);
    // Not the contract's shape: refused before any lookup.
    expect((await exchange('short', late.verifier)).status).toBe(400);
  });

  it('lets only members who manage agents approve, and only with a well-formed challenge', async () => {
    const ws = await newWorkspace('cli-login-roles');
    const operator = await addMember(ws.owner, ws.id, 'cli-operator', 'operator');
    expect((await authorize(operator, ws.id, pkce().challenge)).status).toBe(403);
    expect((await authorize(ws.owner, ws.id, 'not-a-challenge')).status).toBe(400);
    const other = await newWorkspace('cli-login-other');
    expect((await authorize(other.owner, ws.id, pkce().challenge)).status).toBe(403);
  });

  it('refuses a code whose approver left the workspace', async () => {
    const ws = await newWorkspace('cli-login-left');
    const admin = await addMember(ws.owner, ws.id, 'cli-admin', 'admin');
    const { code, verifier } = await approved(admin, ws.id);
    await systemPool.query(`delete from member where organization_id = $1 and user_id = (select id from "user" where email = $2)`, [ws.id, admin.email]);
    expect((await exchange(code, verifier)).status).toBe(401);
  });
});

describe('browser login rate limit', () => {
  it('answers 429 once an address used up its exchanges', async () => {
    const limited = await startTestHub({ env: { HUB_AGENT_AUTH_LIMIT_PER_MINUTE: '2' } });
    try {
      const call = () =>
        fetch(new URL('/agent/v1/cli-exchange', limited.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: randomBytes(32).toString('base64url'), verifier: pkce().verifier }),
        });
      expect((await call()).status).toBe(401);
      expect((await call()).status).toBe(401);
      expect((await call()).status).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
