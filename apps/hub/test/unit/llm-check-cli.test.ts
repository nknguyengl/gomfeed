import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { checkLlm, runLlmCheck } from '../../src/cli/llm-check.ts';
import { createUrlGuard } from '../../src/platform/llm/ssrf-guard.ts';

/** A real HTTP server whose next answer each test scripts; it records what the check sent. */
let server: Server;
let baseUrl: string;
let seen: { path: string; authorization: string | undefined; body: Record<string, unknown> }[] = [];
let answer: { status: number; body?: unknown; delayMs?: number } = { status: 200, body: {} };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      seen.push({ path: req.url ?? '', authorization: req.headers.authorization, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} });
      const reply = () => {
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(answer.body ?? {}));
      };
      if (answer.delayMs) setTimeout(reply, answer.delayMs);
      else reply();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(() => {
  seen = [];
  answer = { status: 200, body: {} };
});

const KEY = 'sk-test-secret-key-1234567890';

const openAiEnv = () => ({
  HUB_LLM_KIND: 'openai_compatible',
  HUB_LLM_BASE_URL: `${baseUrl}/v1`,
  HUB_LLM_API_KEY: KEY,
  HUB_LLM_MODEL_CLASSIFY: 'gpt-test',
});

const openAiReply = { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 8, completion_tokens: 4 } };

/** Runs `hub llm check` in process and returns its exit code and every line it wrote. */
async function runCli(env: Record<string, string>): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(['llm', 'check'], { env, stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) });
  return { code, stdout, stderr };
}

describe('hub llm check', () => {
  it('prints ok and exits 0 when a local Ollama answers, as the hub allows its own base URL', async () => {
    answer = { status: 200, body: { message: { role: 'assistant', content: '{"ok":true}' }, prompt_eval_count: 3, eval_count: 4 } };
    const result = await runCli({ HUB_LLM_KIND: 'ollama', HUB_LLM_BASE_URL: baseUrl, HUB_LLM_MODEL_CLASSIFY: 'qwen2.5:7b' });
    expect(result).toEqual({ code: 0, stdout: ['{"ok":true}'], stderr: [] });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.path).toBe('/api/chat');
    expect(seen[0]!.body.model).toBe('qwen2.5:7b');
    expect(seen[0]!.body.messages).toEqual([{ role: 'user', content: 'ping' }]);
  });

  it('sends the key to an OpenAI-compatible server and prints ok when it answers', async () => {
    answer = { status: 200, body: openAiReply };
    const result = await runCli(openAiEnv());
    expect(result).toEqual({ code: 0, stdout: ['{"ok":true}'], stderr: [] });
    expect(seen[0]!.path).toBe('/v1/chat/completions');
    expect(seen[0]!.authorization).toBe(`Bearer ${KEY}`);
  });

  it('reports AUTH and exits 1 when the provider refuses the key', async () => {
    answer = { status: 401, body: { error: { message: 'Incorrect API key provided' } } };
    expect(await runCli(openAiEnv())).toEqual({ code: 1, stdout: ['{"ok":false,"code":"AUTH"}'], stderr: [] });
    answer = { status: 403, body: { error: { message: 'forbidden' } } };
    expect((await runCli(openAiEnv())).stdout).toEqual(['{"ok":false,"code":"AUTH"}']);
  });

  it('reports AUTH when Anthropic refuses the key', async () => {
    answer = { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } };
    // Sends the SDK's requests to the local server instead of api.anthropic.com.
    const toLocal: typeof fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const local = `${baseUrl}${url.pathname}${url.search}`;
      return input instanceof Request ? fetch(new Request(local, input), init) : fetch(local, init);
    };
    const result = await runLlmCheck({ HUB_LLM_KIND: 'anthropic', HUB_LLM_API_KEY: KEY, HUB_LLM_MODEL_CLASSIFY: 'claude-test' }, { fetch: toLocal });
    expect(result).toEqual({ ok: false, code: 'AUTH' });
    expect(seen[0]!.path).toBe('/v1/messages');
  });

  it('reports BLOCKED without sending anything when the URL guard refuses the host', async () => {
    const result = await checkLlm(
      { kind: 'ollama', baseUrl, apiKey: null, models: { classify: 'm', detect: 'm', score: 'm', draft: 'm', suggest_industry: 'm' }, legacy: false },
      { guard: createUrlGuard({ allowedHosts: [] }) },
    );
    expect(result).toEqual({ ok: false, code: 'BLOCKED' });
    expect(seen).toHaveLength(0);
  });

  it('reports TIMEOUT when the provider does not answer in time', async () => {
    answer = { status: 200, body: openAiReply, delayMs: 2_000 };
    expect(await runLlmCheck(openAiEnv(), { timeoutMs: 100 })).toEqual({ ok: false, code: 'TIMEOUT' });
  });

  it('reports UNREACHABLE when nothing listens at the base URL', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    expect(await runLlmCheck({ ...openAiEnv(), HUB_LLM_BASE_URL: `http://127.0.0.1:${port}/v1` })).toEqual({ ok: false, code: 'UNREACHABLE' });
  });

  it('reports CONFIG when the settings are missing or incomplete', async () => {
    expect(await runCli({})).toEqual({ code: 1, stdout: ['{"ok":false,"code":"CONFIG"}'], stderr: [] });
    const { HUB_LLM_MODEL_CLASSIFY: _model, ...noModel } = openAiEnv();
    expect((await runCli(noModel)).stdout).toEqual(['{"ok":false,"code":"CONFIG"}']);
  });

  it('reports FAILED when the provider answers with a server error', async () => {
    answer = { status: 500, body: { error: { message: `upstream saw key ${KEY}` } } };
    expect(await runCli(openAiEnv())).toEqual({ code: 1, stdout: ['{"ok":false,"code":"FAILED"}'], stderr: [] });
  });

  it('never prints the key or the reply, whatever the outcome', async () => {
    const outcomes: { status: number; body: unknown }[] = [
      { status: 200, body: { choices: [{ message: { content: `{"ok":true,"echo":"${KEY}"}` }, finish_reason: 'stop' }] } },
      { status: 401, body: { error: { message: `Incorrect API key provided: ${KEY}` } } },
      { status: 500, body: { error: { message: KEY } } },
    ];
    for (const outcome of outcomes) {
      answer = outcome;
      const { stdout, stderr } = await runCli(openAiEnv());
      const printed = [...stdout, ...stderr].join('\n');
      expect(stdout).toHaveLength(1);
      expect(printed).not.toContain(KEY);
      expect(printed).not.toContain('echo');
    }
    const badUrl = await runCli({ ...openAiEnv(), HUB_LLM_BASE_URL: `not a url ${KEY}` });
    expect([...badUrl.stdout, ...badUrl.stderr].join('\n')).not.toContain(KEY);
  });

  it('refuses arguments', async () => {
    const stderr: string[] = [];
    const code = await main(['llm', 'check', '--verbose'], { env: openAiEnv(), stdout: () => undefined, stderr: (line) => stderr.push(line) });
    expect(code).toBe(2);
    expect(seen).toHaveLength(0);
  });
});
