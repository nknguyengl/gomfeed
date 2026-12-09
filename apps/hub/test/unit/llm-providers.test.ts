import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LlmError, type JsonCompletion } from '../../src/platform/llm/llm-client.ts';
import {
  createAnthropicClient,
  createOllamaClient,
  createOpenAiCompatibleClient,
  createProviderClient,
} from '../../src/platform/llm/providers/index.ts';
import { endpointOf } from '../../src/platform/llm/providers/http-json.ts';
import { OLLAMA_LIST_MAX } from '../../src/platform/llm/providers/ollama.ts';
import { createUrlGuard } from '../../src/platform/llm/ssrf-guard.ts';

/** A real HTTP server whose next answer each test scripts; it records what the clients sent. */
interface Seen {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

let server: Server;
let baseUrl: string;
let seen: Seen[] = [];
let answer: { status: number; body?: unknown; headers?: Record<string, string> } = { status: 200, body: {} };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} });
      res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
      res.end(answer.body === undefined ? '' : typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(() => {
  seen = [];
});

const request: JsonCompletion = {
  messages: [
    { role: 'system', content: 'You judge posts.' },
    { role: 'user', content: '<post>need an app</post>' },
  ],
  schema: { type: 'object', properties: { isLead: { type: 'boolean' } }, required: ['isLead'], additionalProperties: false },
  schemaName: 'lead_detection',
};

/** Sends the SDK's requests to the local server instead of api.anthropic.com. */
const toLocal: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const local = `${baseUrl}${url.pathname}${url.search}`;
  return input instanceof Request ? fetch(new Request(local, input), init) : fetch(local, init);
};

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (err) {
    if (err instanceof LlmError) return err.code;
    throw err;
  }
  throw new Error('expected an LlmError');
};

describe('Ollama provider', () => {
  it('posts a non-streaming, schema-constrained chat and reads content and token counts', async () => {
    answer = { status: 200, body: { message: { role: 'assistant', content: '{"isLead":true}' }, prompt_eval_count: 42, eval_count: 7 } };
    const client = createOllamaClient({ baseUrl: `${baseUrl}/`, model: 'qwen2.5:7b' });
    await expect(client.complete(request)).resolves.toEqual({ text: '{"isLead":true}', inputTokens: 42, outputTokens: 7 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/api/chat' });
    expect(seen[0]!.body).toEqual({ model: 'qwen2.5:7b', stream: false, format: request.schema, options: { temperature: 0 }, messages: request.messages });
    expect(seen[0]!.headers.authorization).toBeUndefined();
  });

  it('bounds every list of the schema, so a model repeating entries still ends its answer', async () => {
    answer = { status: 200, body: { message: { content: '{}' } } };
    const lists = {
      type: 'object',
      properties: {
        keywords: { type: 'array', items: { type: 'string' } },
        few: { type: 'array', items: { type: 'string' }, maxItems: 3 },
        nested: { anyOf: [{ type: 'object', properties: { tags: { type: 'array', items: { type: 'string' } } } }, { type: 'null' }] },
      },
    };
    await createOllamaClient({ baseUrl, model: 'qwen2.5:7b' }).complete({ ...request, schema: lists });
    expect((seen[0]!.body as { format: unknown }).format).toEqual({
      type: 'object',
      properties: {
        keywords: { type: 'array', items: { type: 'string' }, maxItems: OLLAMA_LIST_MAX },
        few: { type: 'array', items: { type: 'string' }, maxItems: 3 },
        nested: { anyOf: [{ type: 'object', properties: { tags: { type: 'array', items: { type: 'string' }, maxItems: OLLAMA_LIST_MAX } } }, { type: 'null' }] },
      },
    });
    expect(lists.properties.keywords).not.toHaveProperty('maxItems');
  });

  it('maps a missing model, a broken reply and an unreachable server', async () => {
    const client = createOllamaClient({ baseUrl, model: 'missing' });
    answer = { status: 404, body: { error: 'model not found' } };
    await expect(client.complete(request)).rejects.toThrow(/ollama pull missing/);
    answer = { status: 200, body: { done: true } };
    expect(await codeOf(client.complete(request))).toBe('UPSTREAM_BROKEN');
    answer = { status: 200, body: 'not json' };
    expect(await codeOf(client.complete(request))).toBe('UPSTREAM_BROKEN');
    answer = { status: 500, body: {} };
    expect(await codeOf(client.complete(request))).toBe('UPSTREAM_BROKEN');
    expect(await codeOf(createOllamaClient({ baseUrl: 'http://127.0.0.1:9', model: 'm' }).complete(request))).toBe('NEED_SETUP');
  });
});

describe('OpenAI-compatible provider', () => {
  it('posts chat/completions with a strict json_schema format and the key as a bearer token', async () => {
    answer = {
      status: 200,
      body: { choices: [{ message: { content: '{"isLead":false}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 5 } },
    };
    const client = createOpenAiCompatibleClient({ baseUrl: `${baseUrl}/v1`, model: 'gpt-x', apiKey: 'sk-test-0000' });
    await expect(client.complete(request)).resolves.toEqual({ text: '{"isLead":false}', inputTokens: 30, outputTokens: 5 });
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/v1/chat/completions' });
    expect(seen[0]!.headers.authorization).toBe('Bearer sk-test-0000');
    expect(seen[0]!.body).toEqual({
      model: 'gpt-x',
      temperature: 0,
      messages: request.messages,
      response_format: { type: 'json_schema', json_schema: { name: 'lead_detection', schema: request.schema, strict: true } },
    });
  });

  it('maps refused keys, rate limits, refusals, truncation and missing usage', async () => {
    const client = createOpenAiCompatibleClient({ baseUrl, model: 'gpt-x', apiKey: 'sk-test-0000' });
    answer = { status: 401, body: { error: 'bad key' } };
    const refused = client.complete(request);
    await expect(refused).rejects.toThrow(/refused the credentials/);
    await expect(refused).rejects.not.toThrow(/sk-test/);
    answer = { status: 429, body: {} };
    expect(await codeOf(client.complete(request))).toBe('RATE_LIMITED');
    answer = { status: 404, body: {} };
    expect(await codeOf(client.complete(request))).toBe('NEED_SETUP');
    answer = { status: 200, body: { choices: [{ message: { content: null, refusal: 'no' } }] } };
    await expect(client.complete(request)).rejects.toThrow(/refused: no/);
    // A refusal or a cut reply is about this post, not the provider.
    expect(await codeOf(client.complete(request))).toBe('BAD_INPUT');
    answer = { status: 200, body: { choices: [{ message: { content: '{"isL' }, finish_reason: 'length' }] } };
    await expect(client.complete(request)).rejects.toThrow(/output token limit/);
    expect(await codeOf(client.complete(request))).toBe('BAD_INPUT');
    answer = { status: 200, body: { choices: [] } };
    expect(await codeOf(client.complete(request))).toBe('UPSTREAM_BROKEN');
    answer = { status: 200, body: { choices: [{ message: { content: '{}' } }] } };
    await expect(client.complete(request)).resolves.toEqual({ text: '{}', inputTokens: null, outputTokens: null });
  });

  it('does not follow redirects', async () => {
    answer = { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } };
    const client = createOpenAiCompatibleClient({ baseUrl, model: 'gpt-x' });
    await expect(client.complete(request)).rejects.toThrow(/redirect \(HTTP 302\)/);
    expect(seen).toHaveLength(1);
  });

  it('checks the URL with the guard before every request', async () => {
    const guarded = createProviderClient(
      { kind: 'openai_compatible', baseUrl, model: 'gpt-x', apiKey: null },
      { guard: createUrlGuard({ allowedHosts: [] }) },
    );
    expect(await codeOf(guarded.complete(request))).toBe('NEED_SETUP');
    expect(seen).toHaveLength(0);
    answer = { status: 200, body: { choices: [{ message: { content: '{}' } }] } };
    const allowed = createProviderClient(
      { kind: 'openai_compatible', baseUrl, model: 'gpt-x', apiKey: null },
      { guard: createUrlGuard({ allowedHosts: [new URL(baseUrl).origin] }) },
    );
    await expect(allowed.complete(request)).resolves.toMatchObject({ text: '{}' });
    expect(seen).toHaveLength(1);
  });

  it('connects to the addresses the guard approved, not to a second DNS answer', async () => {
    answer = { status: 200, body: { choices: [{ message: { content: '{}' } }] } };
    // The host does not resolve at all: the call can only reach the server through the pinned address.
    const pinned = createProviderClient(
      { kind: 'openai_compatible', baseUrl: `http://llm.invalid:${new URL(baseUrl).port}/v1`, model: 'gpt-x', apiKey: null },
      { guard: { check: () => Promise.resolve({ addresses: ['127.0.0.1'] }) } },
    );
    await expect(pinned.complete(request)).resolves.toMatchObject({ text: '{}' });
    expect(seen[0]).toMatchObject({ path: '/v1/chat/completions' });
    expect(seen[0]!.headers.host).toBe(`llm.invalid:${new URL(baseUrl).port}`);
  });

  it('names an OpenCode session after the task, and only for opencode.ai', async () => {
    answer = { status: 200, body: { choices: [{ message: { content: '{}' } }] } };
    const port = new URL(baseUrl).port;
    const pinned = { guard: { check: () => Promise.resolve({ addresses: ['127.0.0.1'] }) } };
    const opencode = createProviderClient({ kind: 'openai_compatible', baseUrl: `http://opencode.ai:${port}/inference/go/v1`, model: 'm', apiKey: null }, pinned);
    await opencode.complete(request);
    await opencode.complete({ ...request, schemaName: 'bad name!' });
    expect(seen.map((s) => s.headers['x-opencode-session'])).toEqual(['hub-lead_detection', 'hub-reply']);
    await createOpenAiCompatibleClient({ baseUrl, model: 'm' }).complete(request);
    expect(seen[2]!.headers['x-opencode-session']).toBeUndefined();
  });
});

describe('endpointOf', () => {
  it('puts the endpoint under the base path', () => {
    expect(endpointOf('https://h.example/v1', '/chat/completions')).toBe('https://h.example/v1/chat/completions');
    expect(endpointOf('https://h.example/v1/', '/chat/completions')).toBe('https://h.example/v1/chat/completions');
    expect(endpointOf('http://h.example:11434', '/api/chat')).toBe('http://h.example:11434/api/chat');
    expect(endpointOf('https://h.example/proxy/openai', 'chat/completions')).toBe('https://h.example/proxy/openai/chat/completions');
  });

  it('refuses a base with a query or a fragment, or no URL at all', () => {
    for (const base of ['https://h.example/v1?key=x', 'https://h.example/v1#x', 'not a url']) {
      expect(() => endpointOf(base, '/chat/completions')).toThrow(LlmError);
    }
  });
});

describe('Anthropic provider', () => {
  const message = (overrides: Record<string, unknown> = {}) => ({
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    content: [{ type: 'text', text: '{"isLead":true}' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 50, output_tokens: 9 },
    ...overrides,
  });

  it('sends the system prompt apart, the user turns and a json_schema output format', async () => {
    answer = { status: 200, body: message() };
    const client = createAnthropicClient({ apiKey: 'sk-ant-test-0000', model: 'claude-test', fetch: toLocal });
    await expect(client.complete(request)).resolves.toEqual({ text: '{"isLead":true}', inputTokens: 50, outputTokens: 9 });
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/v1/messages' });
    expect(seen[0]!.headers.authorization).toBe('Bearer sk-ant-test-0000');
    expect(seen[0]!.headers['x-stainless-retry-count']).toBe('0');
    expect(seen[0]!.body).toMatchObject({
      model: 'claude-test',
      system: 'You judge posts.',
      messages: [{ role: 'user', content: '<post>need an app</post>' }],
      output_config: { format: { type: 'json_schema', schema: request.schema } },
    });
    expect(seen[0]!.body.output_config).not.toHaveProperty('effort');
    await client.complete({ ...request, effort: 'low' });
    expect(seen[1]!.body).toMatchObject({ output_config: { effort: 'low' } });
  });

  it('maps a refused key, rate limits, server errors, refusals and truncation', async () => {
    const client = createAnthropicClient({ apiKey: 'sk-ant-test-0000', model: 'claude-test', fetch: toLocal });
    const apiError = (type: string) => ({ type: 'error', error: { type, message: 'scripted' } });
    answer = { status: 401, body: apiError('authentication_error') };
    expect(await codeOf(client.complete(request))).toBe('NEED_SETUP');
    answer = { status: 429, body: apiError('rate_limit_error') };
    expect(await codeOf(client.complete(request))).toBe('RATE_LIMITED');
    answer = { status: 500, body: apiError('api_error') };
    expect(await codeOf(client.complete(request))).toBe('UPSTREAM_BROKEN');
    answer = { status: 529, body: apiError('overloaded_error') };
    expect(await codeOf(client.complete(request))).toBe('UPSTREAM_BROKEN');
    // A wrong model name answers 404 or 400: the workspace's setup, not the post.
    answer = { status: 404, body: apiError('not_found_error') };
    await expect(client.complete(request)).rejects.toThrow(/check the model name \(HTTP 404\)/);
    answer = { status: 400, body: apiError('invalid_request_error') };
    expect(await codeOf(client.complete(request))).toBe('NEED_SETUP');
    answer = { status: 200, body: message({ stop_reason: 'refusal' }) };
    await expect(client.complete(request)).rejects.toThrow(/refusal/);
    expect(await codeOf(client.complete(request))).toBe('BAD_INPUT');
    answer = { status: 200, body: message({ stop_reason: 'max_tokens' }) };
    await expect(client.complete(request)).rejects.toThrow(/output limit/);
    expect(await codeOf(client.complete(request))).toBe('BAD_INPUT');
    answer = { status: 200, body: message({ content: [] }) };
    await expect(client.complete(request)).rejects.toThrow(/no text block/);
  });

  it('needs a key', () => {
    expect(() => createProviderClient({ kind: 'anthropic', baseUrl: null, model: 'claude-test', apiKey: null }, { guard: createUrlGuard({ allowedHosts: [] }) })).toThrow(
      LlmError,
    );
  });
});

describe('streamed replies', () => {
  /** Collects what `onText` heard. */
  const listen = () => {
    const chunks: string[] = [];
    return { chunks, options: { onText: (chunk: string) => chunks.push(chunk) } };
  };

  it('Ollama streams the message line by line and reads the counts from the last line', async () => {
    const lines = [
      { message: { content: '{"isLead"' }, done: false },
      { message: { content: ':true}' }, done: false },
      { message: { content: '' }, done: true, prompt_eval_count: 42, eval_count: 7 },
    ];
    answer = { status: 200, body: lines.map((l) => JSON.stringify(l)).join('\n') + '\n', headers: { 'content-type': 'application/x-ndjson' } };
    const client = createOllamaClient({ baseUrl, model: 'qwen2.5:7b' });
    const { chunks, options } = listen();
    await expect(client.complete(request, options)).resolves.toEqual({ text: '{"isLead":true}', inputTokens: 42, outputTokens: 7 });
    expect(chunks).toEqual(['{"isLead"', ':true}']);
    expect(seen[0]!.body).toMatchObject({ stream: true });
  });

  it('Ollama refuses a stream that ends before it is done or has a broken line', async () => {
    const client = createOllamaClient({ baseUrl, model: 'm' });
    answer = { status: 200, body: `${JSON.stringify({ message: { content: '{"a"' }, done: false })}\n` };
    expect(await codeOf(client.complete(request, listen().options))).toBe('UPSTREAM_BROKEN');
    answer = { status: 200, body: 'not json\n' };
    expect(await codeOf(client.complete(request, listen().options))).toBe('UPSTREAM_BROKEN');
  });

  it('the OpenAI-compatible client reads server-sent chunks and the usage event', async () => {
    const events = [
      { choices: [{ delta: { content: '{"isLead"' }, finish_reason: null }] },
      { choices: [{ delta: { content: ':false}' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 30, completion_tokens: 5 } },
    ];
    answer = { status: 200, body: `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`, headers: { 'content-type': 'text/event-stream' } };
    const client = createOpenAiCompatibleClient({ baseUrl: `${baseUrl}/v1`, model: 'gpt-x', apiKey: 'sk-test-0000' });
    const { chunks, options } = listen();
    await expect(client.complete(request, options)).resolves.toEqual({ text: '{"isLead":false}', inputTokens: 30, outputTokens: 5 });
    expect(chunks).toEqual(['{"isLead"', ':false}']);
    expect(seen[0]!.body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it('the OpenAI-compatible client maps a streamed refusal, a cut reply and a stream that stops early', async () => {
    const client = createOpenAiCompatibleClient({ baseUrl, model: 'gpt-x' });
    const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');
    answer = { status: 200, body: sse({ choices: [{ delta: { refusal: 'no' }, finish_reason: 'stop' }] }, '[DONE]') };
    expect(await codeOf(client.complete(request, listen().options))).toBe('BAD_INPUT');
    answer = { status: 200, body: sse({ choices: [{ delta: { content: '{"is' }, finish_reason: 'length' }] }, '[DONE]') };
    expect(await codeOf(client.complete(request, listen().options))).toBe('BAD_INPUT');
    answer = { status: 200, body: sse({ choices: [{ delta: { content: '{"is' }, finish_reason: null }] }) };
    expect(await codeOf(client.complete(request, listen().options))).toBe('UPSTREAM_BROKEN');
  });

  it('the Anthropic client streams text deltas and reads the final message', async () => {
    const events: [string, unknown][] = [
      ['message_start', { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-test', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 50, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"isLead"' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ':true}' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    answer = { status: 200, body: events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''), headers: { 'content-type': 'text/event-stream' } };
    const client = createAnthropicClient({ apiKey: 'sk-ant-test-0000', model: 'claude-test', fetch: toLocal });
    const { chunks, options } = listen();
    await expect(client.complete(request, options)).resolves.toEqual({ text: '{"isLead":true}', inputTokens: 50, outputTokens: 9 });
    expect(chunks).toEqual(['{"isLead"', ':true}']);
    expect(seen[0]!.body).toMatchObject({ stream: true });
  });
});
