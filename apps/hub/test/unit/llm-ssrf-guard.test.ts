import { describe, expect, it } from 'vitest';
import { createUrlGuard, isBlockedAddress, normalizeAllowedTarget, UnsafeUrlError, type HostLookup } from '../../src/platform/llm/ssrf-guard.ts';

const resolvesTo =
  (table: Record<string, string[]>): HostLookup =>
  async (host) => {
    const answer = table[host];
    if (!answer) throw new Error('ENOTFOUND');
    return answer;
  };

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '0:0:0:0:0:ffff:7f00:1',
    '::0.0.0.1',
    '::8.8.8.8',
    '::a00:1',
    'fe80::1%eth0',
    'not-an-ip',
  ])('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each(['1.1.1.1', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808'])('allows public %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe('createUrlGuard', () => {
  const lookup = resolvesTo({
    'api.example.com': ['93.184.216.34'],
    'internal.example.com': ['10.0.0.5'],
    'mixed.example.com': ['93.184.216.34', '127.0.0.1'],
    'empty.example.com': [],
    'ollama.lan': ['192.168.1.20'],
  });

  it('lets a public host through', async () => {
    await expect(createUrlGuard({ allowedHosts: [], lookup }).check('https://api.example.com/v1')).resolves.toEqual({ addresses: ['93.184.216.34'] });
    await expect(createUrlGuard({ allowedHosts: [], lookup }).check('http://8.8.8.8:11434')).resolves.toEqual({ addresses: ['8.8.8.8'] });
  });

  it('refuses private, loopback and metadata addresses, literal or resolved', async () => {
    const guard = createUrlGuard({ allowedHosts: [], lookup });
    for (const url of ['http://127.0.0.1:11434', 'http://[::1]:8080', 'http://169.254.169.254/latest', 'https://internal.example.com', 'https://mixed.example.com']) {
      await expect(guard.check(url)).rejects.toBeInstanceOf(UnsafeUrlError);
    }
  });

  it('refuses hosts that do not resolve, other schemes and invalid URLs', async () => {
    const guard = createUrlGuard({ allowedHosts: [], lookup });
    await expect(guard.check('https://nowhere.example.com')).rejects.toThrow(/does not resolve/);
    await expect(guard.check('https://empty.example.com')).rejects.toThrow(/does not resolve/);
    await expect(guard.check('file:///etc/passwd')).rejects.toThrow(/http or https/);
    await expect(guard.check('ftp://api.example.com')).rejects.toThrow(/http or https/);
    await expect(guard.check('not a url')).rejects.toThrow(/not a valid URL/);
  });

  it('refuses a query, a fragment or credentials in the URL', async () => {
    const guard = createUrlGuard({ allowedHosts: ['http://127.0.0.1:11434'], lookup });
    await expect(guard.check('https://api.example.com/v1?x=1')).rejects.toThrow(/query or a fragment/);
    await expect(guard.check('https://api.example.com/v1#frag')).rejects.toThrow(/query or a fragment/);
    await expect(guard.check('http://127.0.0.1:11434/?')).resolves.toEqual({ addresses: null });
    await expect(guard.check('https://user:pw@api.example.com/v1')).rejects.toThrow(/credentials/);
  });

  it('lets an operator-allowed origin or host:port through even on a private network, and nothing else of that host', async () => {
    const guard = createUrlGuard({ allowedHosts: ['http://Ollama.LAN:11434', '[::1]:8080', '127.0.0.1:9000'], lookup });
    await expect(guard.check('http://ollama.lan:11434/api/chat')).resolves.toEqual({ addresses: null });
    await expect(guard.check('http://ollama.lan:8080')).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(guard.check('https://ollama.lan:11434')).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(guard.check('http://[::1]:8080/v1')).resolves.toEqual({ addresses: null });
    await expect(guard.check('http://[::1]:11434')).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(guard.check('http://127.0.0.1:9000')).resolves.toEqual({ addresses: null });
    await expect(guard.check('https://127.0.0.1:9000')).resolves.toEqual({ addresses: null });
    await expect(guard.check('http://127.0.0.1:11434')).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('refuses an allow-list entry that is not an origin or host:port', () => {
    expect(() => createUrlGuard({ allowedHosts: ['127.0.0.1'] })).toThrow(/host:port/);
  });
});

describe('normalizeAllowedTarget', () => {
  it.each([
    ['http://Ollama.LAN:11434', 'http://ollama.lan:11434'],
    ['https://vllm.internal', 'https://vllm.internal'],
    ['https://vllm.internal:443/', 'https://vllm.internal'],
    ['http://[::1]:8080', 'http://[::1]:8080'],
    [' vllm.lan:8000 ', 'vllm.lan:8000'],
    ['[::1]:8080', '[::1]:8080'],
    ['10.0.0.5:80', '10.0.0.5:80'],
  ])('reads %s as %s', (entry, target) => {
    expect(normalizeAllowedTarget(entry)).toBe(target);
  });

  it.each(['vllm.lan', '127.0.0.1', 'http://x.example/path', 'http://x.example?q', 'ftp://x.example:21', 'http://u:p@x.example:80', 'x.example:0', 'x.example:70000', 'a b:80'])(
    'refuses %s',
    (entry) => {
      expect(normalizeAllowedTarget(entry)).toBeNull();
    },
  );
});
