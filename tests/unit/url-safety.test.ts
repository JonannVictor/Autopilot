// SSRF protection of the company research: URL checks, DNS checks at
// connection time and redirects. No real network access: resolvers and
// transports are fakes, and the one real transport test fails at DNS time.

import { describe, expect, it, vi } from 'vitest';
import { createNodeTransport, createSafeLookup, fetchPublicPage, FetchPageError, type Transport } from '@/lib/research/safe-fetch';
import { assertPublicUrl, isBlockedAddress, normalizeWebsiteInput, UnsafeUrlError } from '@/lib/research/url-safety';

function reason(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof UnsafeUrlError ? error.reason : `other:${String(error)}`;
  }
}

describe('normalizeWebsiteInput', () => {
  it('accepts public websites, with or without protocol', () => {
    expect(normalizeWebsiteInput('suaempresa.com.br').href).toBe('https://suaempresa.com.br/');
    expect(normalizeWebsiteInput('  www.suaempresa.com.br/sobre  ').href).toBe('https://www.suaempresa.com.br/sobre');
    expect(normalizeWebsiteInput('https://suaempresa.com.br').href).toBe('https://suaempresa.com.br/');
    expect(normalizeWebsiteInput('HTTPS://SuaEmpresa.com.br:443/#topo').href).toBe('https://suaempresa.com.br/');
  });

  it('accepts HTTP (some small business sites have no TLS) and HTTPS', () => {
    expect(normalizeWebsiteInput('http://suaempresa.com.br').protocol).toBe('http:');
    expect(normalizeWebsiteInput('https://suaempresa.com.br').protocol).toBe('https:');
    expect(normalizeWebsiteInput('http://suaempresa.com.br:80').href).toBe('http://suaempresa.com.br/');
  });

  it('rejects invalid input', () => {
    for (const value of ['', '   ', 'não é um site', 'https://', 'https://exa mple.com', 'x'.repeat(3000)]) {
      expect(reason(() => normalizeWebsiteInput(value)), value).not.toBeNull();
    }
  });

  it('rejects protocols other than HTTP/HTTPS', () => {
    for (const value of ['ftp://suaempresa.com.br', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,oi', 'gopher://x.com']) {
      expect(reason(() => normalizeWebsiteInput(value)), value).toBe('protocol');
    }
  });

  it('rejects localhost and loopback in every notation', () => {
    const cases = [
      'localhost',
      'http://localhost:3000',
      'https://localhost',
      'https://app.localhost',
      'https://127.0.0.1',
      'http://127.1',
      'http://2130706433',
      'http://0x7f000001',
      'http://0177.0.0.1',
      'http://0.0.0.0',
      'http://[::1]',
      'http://[::]',
      'http://[::ffff:127.0.0.1]',
      'http://[0:0:0:0:0:ffff:7f00:1]',
    ];
    for (const value of cases) expect(reason(() => normalizeWebsiteInput(value)), value).not.toBeNull();
  });

  it('rejects private networks', () => {
    for (const value of ['http://10.0.0.5', 'http://172.16.3.4', 'http://172.31.255.255', 'http://192.168.0.1', 'http://100.64.1.1', 'http://[fd12::1]', 'http://[fe80::1]']) {
      expect(reason(() => normalizeWebsiteInput(value)), value).toBe('private_address');
    }
  });

  it('rejects cloud metadata endpoints', () => {
    for (const value of [
      'http://169.254.169.254/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/',
      'http://[fd00:ec2::254]/',
      'http://100.100.100.200/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://metadata/',
    ]) {
      expect(reason(() => normalizeWebsiteInput(value)), value).not.toBeNull();
    }
  });

  it('rejects internal names, credentials and non-default ports', () => {
    expect(reason(() => normalizeWebsiteInput('http://intranet'))).toBe('hostname');
    expect(reason(() => normalizeWebsiteInput('http://db.internal'))).toBe('hostname');
    expect(reason(() => normalizeWebsiteInput('http://nas.local'))).toBe('hostname');
    expect(reason(() => normalizeWebsiteInput('https://user:pass@suaempresa.com.br'))).toBe('credentials');
    expect(reason(() => normalizeWebsiteInput('https://admin@suaempresa.com.br'))).toBe('credentials');
    expect(reason(() => normalizeWebsiteInput('https://suaempresa.com.br:8080'))).toBe('port');
    expect(reason(() => normalizeWebsiteInput('http://suaempresa.com.br:6379'))).toBe('port');
  });
});

describe('assertPublicUrl (redirect targets)', () => {
  it('refuses an HTTPS → HTTP downgrade', () => {
    expect(reason(() => assertPublicUrl('http://suaempresa.com.br/', new URL('https://suaempresa.com.br/')))).toBe('downgrade');
    expect(assertPublicUrl('https://suaempresa.com.br/', new URL('http://suaempresa.com.br/')).protocol).toBe('https:');
  });
});

describe('isBlockedAddress', () => {
  it('allows public unicast addresses', () => {
    for (const address of ['8.8.8.8', '1.1.1.1', '200.147.67.142', '2606:4700:4700::1111', '2800:3f0:4001:80b::200e']) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
  });

  it('blocks private, reserved and embedded-private addresses (fails closed on garbage)', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '169.254.169.254',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::ffff:10.0.0.1',
      '64:ff9b::a9fe:a9fe', // NAT64 → 169.254.169.254
      '2002:7f00:1::', // 6to4 → 127.0.0.1
      'fd00:ec2::254',
      'ff02::1',
      'not-an-ip',
      '',
    ]) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
  });
});

describe('DNS check at connection time', () => {
  const lookupOnce = (lookup: ReturnType<typeof createSafeLookup>, all = false) =>
    new Promise<unknown>((resolve, reject) =>
      lookup('site.com.br', { all }, (error: Error | null, address: unknown) => (error ? reject(error) : resolve(address))),
    );

  it('resolves public names', async () => {
    const lookup = createSafeLookup(async () => [{ address: '200.147.67.142', family: 4 }]);
    await expect(lookupOnce(lookup)).resolves.toBe('200.147.67.142');
  });

  it('refuses a public-looking name that points to a private IP', async () => {
    const lookup = createSafeLookup(async () => [{ address: '10.0.0.7', family: 4 }]);
    await expect(lookupOnce(lookup)).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('refuses mixed answers (one private address is enough)', async () => {
    const lookup = createSafeLookup(async () => [
      { address: '200.147.67.142', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]);
    await expect(lookupOnce(lookup, true)).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('the real transport never connects when DNS returns a private address', async () => {
    const transport = createNodeTransport(async () => [{ address: '127.0.0.1', family: 4 }]);
    await expect(fetchPublicPage('https://rebinding-attack.com.br/', { transport })).rejects.toBeInstanceOf(UnsafeUrlError);
  });
});

describe('fetchPublicPage', () => {
  const html = (body: string, headers: Record<string, string> = {}) => ({
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
    body: async () => Buffer.from(body),
  });
  const redirect = (location: string, status = 302) => ({ status, headers: { location }, body: async () => Buffer.alloc(0) });

  it('returns the HTML of a public page', async () => {
    const transport = vi.fn<Transport>(async () => html('<h1>Olá</h1>'));
    const page = await fetchPublicPage('https://suaempresa.com.br/', { transport });
    expect(page.body).toBe('<h1>Olá</h1>');
    expect(page.url.href).toBe('https://suaempresa.com.br/');
  });

  it('refuses the URL before any request when it is private', async () => {
    const transport = vi.fn<Transport>(async () => html('x'));
    await expect(fetchPublicPage('http://192.168.0.10/', { transport })).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(transport).not.toHaveBeenCalled();
  });

  it('follows safe redirects', async () => {
    const transport = vi
      .fn<Transport>()
      .mockResolvedValueOnce(redirect('https://www.suaempresa.com.br/'))
      .mockResolvedValueOnce(html('ok'));
    const page = await fetchPublicPage('https://suaempresa.com.br/', { transport });
    expect(page.url.href).toBe('https://www.suaempresa.com.br/');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('does not follow redirects to metadata, localhost, private IPs, downgrades or other protocols', async () => {
    for (const location of [
      'http://169.254.169.254/latest/meta-data/iam/',
      'http://localhost:8080/admin',
      'https://10.0.0.1/',
      'http://suaempresa.com.br/',
      'file:///etc/passwd',
      'https://user:pw@suaempresa.com.br/',
    ]) {
      const transport = vi.fn<Transport>().mockResolvedValueOnce(redirect(location)).mockResolvedValue(html('segredo'));
      await expect(fetchPublicPage('https://suaempresa.com.br/', { transport }), location).rejects.toBeInstanceOf(UnsafeUrlError);
      expect(transport).toHaveBeenCalledTimes(1);
    }
  });

  it('stops after too many redirects', async () => {
    const transport = vi.fn<Transport>(async (url) => redirect(`${url.href}x`));
    await expect(fetchPublicPage('https://suaempresa.com.br/', { transport })).rejects.toMatchObject({ reason: 'too_many_redirects' });
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('refuses non-HTML content, error statuses and oversized responses', async () => {
    await expect(
      fetchPublicPage('https://suaempresa.com.br/', { transport: async () => html('{}', { 'content-type': 'application/json' }) }),
    ).rejects.toMatchObject({ reason: 'not_html' });
    await expect(
      fetchPublicPage('https://suaempresa.com.br/', { transport: async () => ({ ...html('x'), status: 404 }) }),
    ).rejects.toMatchObject({ reason: 'status', status: 404 });
    await expect(
      fetchPublicPage('https://suaempresa.com.br/', { transport: async () => html('x', { 'content-length': '999999999' }) }),
    ).rejects.toMatchObject({ reason: 'too_large' });
  });

  it('times out', async () => {
    const transport: Transport = (_url, { signal }) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    await expect(fetchPublicPage('https://suaempresa.com.br/', { transport, timeoutMs: 30 })).rejects.toEqual(
      new FetchPageError('timeout'),
    );
  });

  it('decodes the declared charset', async () => {
    const transport: Transport = async () => ({
      status: 200,
      headers: { 'content-type': 'text/html; charset=iso-8859-1' },
      body: async () => Buffer.from([0x53, 0xe3, 0x6f, 0x20, 0x50, 0x61, 0x75, 0x6c, 0x6f]),
    });
    expect((await fetchPublicPage('https://suaempresa.com.br/', { transport })).body).toBe('São Paulo');
  });
});
