import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EvalFileError, parseLabelledPosts, parseNotLeads, sumUsage } from '../../src/cli/eval-leads.ts';
import { main } from '../../src/cli.ts';
import { createLogger } from '../../src/platform/logger.ts';

const FIXTURE = fileURLToPath(new URL('../fixtures/eval-leads.jsonl', import.meta.url));
const INDUSTRY = fileURLToPath(new URL('../fixtures/eval-industry.json', import.meta.url));

/**
 * A fake model server with a fixed, imperfect rule: a post asking with "cần", "need", "looking" or
 * "làm app" is a lead. On the fixture that is 4 true positives, 1 false positive (a studio
 * advertising "nhận làm app") and 2 true negatives; the "cafe" post gets a reply that is not JSON.
 * It answers Ollama's `/api/chat` (10 input and 3 output tokens a call) and an OpenAI-compatible
 * `/v1/chat/completions` (20 and 5), and keeps the model and the bearer key each call named.
 */
let server: Server;
let ollamaUrl: string;
let calls = 0;
let seen: { path: string; model: string; authorization: string | undefined; system: string; user: string }[] = [];
const KEY = 'sk-test-key-not-real-1234567890';

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      calls++;
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; messages: { role: string; content: string }[] };
      seen.push({ path: req.url ?? '', model: body.model, authorization: req.headers.authorization, system: body.messages.find((m) => m.role === 'system')?.content ?? '', user: body.messages.find((m) => m.role === 'user')?.content ?? '' });
      const user = body.messages.find((m) => m.role === 'user')?.content ?? '';
      const post = /<post>([\s\S]*)<\/post>/.exec(user)?.[1] ?? '';
      const content = /cafe/i.test(post)
        ? 'Sure! It is not a lead.'
        : JSON.stringify({ isLead: /cần|need|looking|làm app/i.test(post), reason: 'scripted' });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/v1/chat/completions') {
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 5 } }));
      } else {
        res.end(JSON.stringify({ message: { role: 'assistant', content }, prompt_eval_count: 10, eval_count: 3 }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  ollamaUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

async function runCli(argv: string[], extraEnv: Record<string, string> = {}): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, {
    env: { PATH: process.env.PATH, ...extraEnv },
    logger: createLogger({ name: 'test', level: 'fatal' }),
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  });
  return { code, out, err };
}

describe('parseLabelledPosts', () => {
  it('reads one labelled post per line and skips blank lines', () => {
    const posts = parseLabelledPosts('{"text":"need an app","author":"a","channel":"x","label":true}\n\n{"text":"hi","channel":"facebook","label":false}\n');
    expect(posts).toEqual([
      { post: { text: 'need an app', author: 'a', channel: 'x' }, label: true },
      { post: { text: 'hi', author: null, channel: 'facebook' }, label: false },
    ]);
  });

  it('names the line that is wrong', () => {
    expect(() => parseLabelledPosts('{"text":"a","channel":"x","label":true}\n{nope')).toThrow(new EvalFileError('line 2: not JSON'));
    expect(() => parseLabelledPosts('{"text":"a","channel":"x","label":"yes"}')).toThrow(/line 1: label/);
    expect(() => parseLabelledPosts('{"text":"a","channel":"x","label":true,"extra":1}')).toThrow(/line 1/);
    expect(() => parseLabelledPosts('\n\n')).toThrow(/no labelled posts/);
  });
});

describe('parseNotLeads', () => {
  it('reads one example per line, the reason optional, and names a bad line', () => {
    expect(parseNotLeads('{"text":"Tuyển dev","reason":"a job post"}\n\n{"text":"Nhận chụp ảnh"}\n')).toEqual([
      { text: 'Tuyển dev', reason: 'a job post' },
      { text: 'Nhận chụp ảnh', reason: null },
    ]);
    expect(parseNotLeads('')).toEqual([]);
    expect(() => parseNotLeads('{"text":"a"}\n{nope')).toThrow(new EvalFileError('not-leads line 2: not JSON'));
    expect(() => parseNotLeads('{"text":"a","label":false}')).toThrow(/not-leads line 1/);
  });
});

describe('sumUsage', () => {
  it('adds up the reported tokens and counts the calls that reported none', () => {
    expect(
      sumUsage([
        { inputTokens: 100, outputTokens: 20 },
        { inputTokens: null, outputTokens: null },
        { inputTokens: 50, outputTokens: null },
      ]),
    ).toEqual({ calls: 3, inputTokens: 150, outputTokens: 20, unreported: 1 });
    expect(sumUsage([])).toEqual({ calls: 0, inputTokens: 0, outputTokens: 0, unreported: 0 });
  });
});

describe('hub eval leads', () => {
  it('prints precision, recall, F1 and the confusion matrix for the fixture', async () => {
    calls = 0;
    const { code, out, err } = await runCli(['eval', 'leads', '--file', FIXTURE, '--industry', INDUSTRY, '--ollama', ollamaUrl, '--model', 'fake-7b']);
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(calls).toBe(8);
    const text = out.join('\n');
    expect(text).toContain('model: fake-7b  prompt: detect@v5  posts: 8  answered: 7  errors: 1');
    expect(text).toContain('precision: 0.800  recall: 1.000  f1: 0.889');
    // The reply that is not JSON still cost tokens, so all 8 calls count.
    expect(text).toContain('tokens: input 80  output 24  calls 8  per call: input 10.0  output 3.0');
    expect(text).not.toContain('reported no tokens');
    expect(text).toMatch(/actual lead\s+4\s+0/);
    expect(text).toMatch(/actual not\s+1\s+2/);
    expect(text).toMatch(/line 8: BAD_INPUT detect@v5: the reply is not JSON/);
  });

  it('shows the detect prompt the examples of --not-leads', async () => {
    seen = [];
    const dir = await mkdtemp(join(tmpdir(), 'eval-not-leads-'));
    const file = join(dir, 'not-leads.jsonl');
    await writeFile(file, '{"text":"Nhận chụp ảnh cưới giá rẻ","reason":"a studio advertising"}\n');
    const { code } = await runCli(['eval', 'leads', '--file', FIXTURE, '--industry', INDUSTRY, '--ollama', ollamaUrl, '--model', 'm', '--not-leads', file]);
    expect(code).toBe(0);
    expect(seen).toHaveLength(8);
    expect(seen.every((s) => s.user.includes('<example>\nNhận chụp ảnh cưới giá rẻ\nWhy not: a studio advertising\n</example>'))).toBe(true);
    seen = [];
    await runCli(['eval', 'leads', '--file', FIXTURE, '--industry', INDUSTRY, '--ollama', ollamaUrl, '--model', 'm']);
    expect(seen.every((s) => s.user.includes('<not_leads>\n(none yet)\n</not_leads>'))).toBe(true);
  });

  it('stops early and exits 1 when the model is unreachable', async () => {
    const { code, out } = await runCli(['eval', 'leads', '--file', FIXTURE, '--industry', INDUSTRY, '--ollama', 'http://127.0.0.1:9', '--model', 'm']);
    expect(code).toBe(1);
    expect(out.join('\n')).toMatch(/stopped early: NEED_SETUP/);
    expect(out.join('\n')).toContain('tokens: input 0  output 0  calls 1  per call: input -  output -  (1 calls reported no tokens)');
  });

  it('exits 1 on a file it cannot read', async () => {
    const { code, err } = await runCli(['eval', 'leads', '--file', '/nonexistent/posts.jsonl', '--industry', INDUSTRY, '--ollama', ollamaUrl, '--model', 'm']);
    expect(code).toBe(1);
    expect(err.join('\n')).toMatch(/cannot read .*ENOENT/);
  });

  it('exits 1 on an industry file that is not an industry profile', async () => {
    const { code, err } = await runCli(['eval', 'leads', '--file', FIXTURE, '--industry', FIXTURE, '--ollama', ollamaUrl, '--model', 'm']);
    expect(code).toBe(1);
    expect(err.join('\n')).toMatch(/eval-leads\.jsonl: not JSON/);
  });

  it('runs a prompt without an industry profile when it reads none', async () => {
    const { code, out } = await runCli(['eval', 'leads', '--file', FIXTURE, '--prompt', 'detect@v1', '--ollama', ollamaUrl, '--model', 'm']);
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('prompt: detect@v1');
  });

  it("runs on the hub's HUB_LLM_* provider with its detect model, never printing the key", async () => {
    seen = [];
    const hubLlm = {
      HUB_LLM_KIND: 'openai_compatible',
      HUB_LLM_BASE_URL: `${ollamaUrl}/v1`,
      HUB_LLM_API_KEY: KEY,
      HUB_LLM_MODEL_CLASSIFY: 'classify-small',
      HUB_LLM_MODEL_DETECT: 'detect-large',
    };
    const { code, out, err } = await runCli(['eval', 'leads', '--file', FIXTURE, '--industry', INDUSTRY, '--hub-llm'], hubLlm);
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(seen).toHaveLength(8);
    expect(new Set(seen.map((s) => `${s.path} ${s.model} ${s.authorization}`))).toEqual(new Set([`/v1/chat/completions detect-large Bearer ${KEY}`]));
    const text = out.join('\n');
    expect(text).toContain('model: detect-large  prompt: detect@v5  posts: 8  answered: 7  errors: 1');
    expect(text).toContain('precision: 0.800  recall: 1.000  f1: 0.889');
    expect(text).toContain('tokens: input 160  output 40  calls 8  per call: input 20.0  output 5.0');
    expect(text).not.toContain(KEY);
  });

  it('falls back to the classify model when HUB_LLM_MODEL_DETECT is unset, as the hub does', async () => {
    seen = [];
    const hubLlm = { HUB_LLM_KIND: 'ollama', HUB_LLM_BASE_URL: ollamaUrl, HUB_LLM_MODEL_CLASSIFY: 'classify-small' };
    const { code, out } = await runCli(['eval', 'leads', '--file', FIXTURE, '--prompt', 'detect@v1', '--hub-llm'], hubLlm);
    expect(code).toBe(0);
    expect(seen).toHaveLength(8);
    expect(seen.every((s) => s.path === '/api/chat' && s.model === 'classify-small')).toBe(true);
    expect(out.join('\n')).toContain('model: classify-small  prompt: detect@v1');
  });

  it('exits 1 naming the HUB_LLM_* variables that are wrong, without their values', async () => {
    const { code, out, err } = await runCli(['eval', 'leads', '--file', FIXTURE, '--industry', INDUSTRY, '--hub-llm'], {
      HUB_LLM_KIND: 'anthropic',
      HUB_LLM_API_KEY: KEY,
      HUB_LLM_BASE_URL: 'https://llm.example.com',
    });
    expect(code).toBe(1);
    const text = [...out, ...err].join('\n');
    expect(text).toMatch(/HUB_LLM_MODEL_CLASSIFY \(missing\)/);
    expect(text).toMatch(/HUB_LLM_BASE_URL \(invalid\)/);
    expect(text).not.toContain(KEY);
  });

  it('exits 2 when --hub-llm finds no HUB_LLM_KIND', async () => {
    const { code, err } = await runCli(['eval', 'leads', '--file', FIXTURE, '--industry', INDUSTRY, '--hub-llm']);
    expect(code).toBe(2);
    expect(err.join('\n')).toMatch(/--hub-llm needs HUB_LLM_KIND/);
  });

  it.each([
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--hub-llm', '--ollama', 'http://x'], /--hub-llm reads its provider/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--hub-llm', '--model', 'm'], /--hub-llm reads its provider/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--hub-llm', '--provider', '00000000-0000-4000-8000-000000000001'], /--hub-llm reads its provider/],
    [['eval', 'leads', '--ollama', 'http://x', '--model', 'm'], /--file/],
    [['eval', 'leads', '--file', 'f', '--ollama', 'http://x', '--model', 'm'], /detect@v5 needs --industry/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i'], /--hub-llm, --ollama <url> --model <name>, or --provider/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--ollama', 'http://x'], /--model/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--ollama', 'ftp://x', '--model', 'm'], /http\(s\) URL/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--ollama', 'http://x', '--model', 'm', '--provider', 'p'], /either --ollama/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--provider', 'not-a-uuid', '--workspace', 'w'], /provider uuid/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--provider', '00000000-0000-4000-8000-000000000001'], /--workspace/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--provider', '00000000-0000-4000-8000-000000000001', '--workspace', '00000000-0000-4000-8000-000000000002', '--model', 'm'], /--model goes with --ollama/],
    [['eval', 'leads', '--file', 'f', '--ollama', 'http://x', '--model', 'm', '--prompt', 'score@v1'], /detect prompt version/],
    [['eval', 'leads', '--file', 'f', '--ollama', 'http://x', '--model', 'm', '--prompt', '../detect@v1'], /detect prompt version/],
    [['eval', 'leads', '--file', 'f', '--bogus'], /bogus/],
    [['eval', 'leads', '--file', 'f', '--industry', 'i', '--ollama', 'http://x', '--model', 'm', '--not-leads', ''], /--not-leads needs/],
  ])('exits 2 on bad flags: %j', async (argv, message) => {
    const { code, err } = await runCli(argv);
    expect(code).toBe(2);
    expect(err.join('\n')).toMatch(message);
  });
});
