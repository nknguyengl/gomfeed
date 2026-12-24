import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CreateApiKeyInput,
  McpDraftUpdateInput,
  McpLead,
  McpLeadGetInput,
  McpLeadList,
  McpLeadListInput,
  McpLeadMarkInput,
  McpSourceList,
  McpSourceListInput,
} from '../src/index.ts';

const LEAD = '0b9f3a52-6f0e-4d0b-9a53-0d1f6a1f2c11';

describe('API key input', () => {
  it('makes a read-only key when no scope is named', () => {
    expect(CreateApiKeyInput.parse({ name: ' Claude ', expiresInDays: null })).toEqual({ name: 'Claude', scopes: ['read'], expiresInDays: null });
  });

  it.each([[['draft']], [['read', 'read']], [[]], [['read', 'approve']]])('refuses scopes %j', (scopes) => {
    expect(CreateApiKeyInput.safeParse({ name: 'k', scopes, expiresInDays: null }).success).toBe(false);
  });

  it.each([0, 366, 1.5])('refuses a lifetime of %s days', (expiresInDays) => {
    expect(CreateApiKeyInput.safeParse({ name: 'k', expiresInDays }).success).toBe(false);
  });
});

describe('MCP tool schemas', () => {
  it('caps a page at 50 leads', () => {
    expect(McpLeadListInput.parse({}).limit).toBe(20);
    expect(McpLeadListInput.safeParse({ limit: 51 }).success).toBe(false);
  });

  it('has no way to approve a lead', () => {
    for (const action of ['approve', 'approved', 'post']) {
      expect(McpLeadMarkInput.safeParse({ id: LEAD, version: 1, action }).success).toBe(false);
    }
  });

  it('takes the posted text only with posted_manually', () => {
    expect(McpLeadMarkInput.safeParse({ id: LEAD, version: 1, action: 'posted_manually', text: 'Đã trả lời' }).success).toBe(true);
    expect(McpLeadMarkInput.safeParse({ id: LEAD, version: 1, action: 'skip', text: 'x' }).success).toBe(false);
  });

  it.each(Object.entries({ McpLeadListInput, McpLeadList, McpLeadGetInput, McpLead, McpSourceListInput, McpSourceList, McpDraftUpdateInput, McpLeadMarkInput }))(
    '%s becomes a JSON Schema an assistant can read',
    (_name, schema) => {
      expect(z.toJSONSchema(schema, { io: 'input' })).toMatchObject({ type: 'object' });
    },
  );
});
