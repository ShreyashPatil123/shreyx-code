import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractReadablePageContent,
  isAllowedContentType,
  isBlockedIpAddress,
  safePublicFetch,
  validateAndResolvePublicUrl,
} from './urlSecurity';
import { WebResearchService } from './webResearchService';
import { ShreyXDatabase } from '../db';
import { CredentialVault } from '../freeFinder/vault';

test('isBlockedIpAddress blocks loopback, RFC1918, cloud metadata, CGNAT, and private IPv6 addresses', () => {
  const blocked = [
    '127.0.0.1',
    '127.10.20.30',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
  ];
  for (const ip of blocked) {
    assert.equal(isBlockedIpAddress(ip), true, `Expected ${ip} to be blocked`);
  }

  const allowed = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'];
  for (const ip of allowed) {
    assert.equal(isBlockedIpAddress(ip), false, `Expected ${ip} to be allowed`);
  }
});

test('validateAndResolvePublicUrl blocks non-HTTP protocols, credentials in URL, localhost, and DNS resolving to private IPs', async () => {
  await assert.rejects(() => validateAndResolvePublicUrl('file:///etc/passwd'), /http:\/\/ and https:\/\//i);
  await assert.rejects(() => validateAndResolvePublicUrl('http://user:pass@example.com/'), /credentials/i);
  await assert.rejects(() => validateAndResolvePublicUrl('http://localhost:3000/api'), /restricted|private|loopback/i);
  await assert.rejects(
    () => validateAndResolvePublicUrl('http://169.254.169.254/latest/meta-data/'),
    /restricted|private|loopback/i
  );

  // DNS rebinding / internal resolution check
  await assert.rejects(
    () =>
      validateAndResolvePublicUrl('https://rebind.example.com/', async () => [
        { address: '127.0.0.1', family: 4 },
      ]),
    /restricted|private|loopback/i
  );

  const ok = await validateAndResolvePublicUrl('https://docs.example.com/guide', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  assert.equal(ok.url.hostname, 'docs.example.com');
  assert.deepEqual(ok.resolvedAddresses, ['93.184.216.34']);
});

test('safePublicFetch re-validates redirects and blocks redirect-to-localhost and binary content types', async () => {
  const publicLookup = async (host: string) => {
    if (host === 'evil-redirect.example.com' || host === 'docs.example.com') {
      return [{ address: '93.184.216.34', family: 4 }];
    }
    return [{ address: '127.0.0.1', family: 4 }];
  };

  // Redirect to internal metadata IP must be blocked
  const redirectFetch: typeof fetch = async () =>
    new Response(null, {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
    });

  await assert.rejects(
    () =>
      safePublicFetch('https://evil-redirect.example.com/start', {
        lookupFn: publicLookup,
        fetchFn: redirectFetch,
        sessionKey: 'test-redirect',
      }),
    /restricted|private|loopback/i
  );

  // Binary executable response must be blocked
  assert.equal(isAllowedContentType('application/octet-stream'), false);
  assert.equal(isAllowedContentType('text/html; charset=utf-8'), true);
  assert.equal(isAllowedContentType('application/json'), true);

  const binaryFetch: typeof fetch = async () =>
    new Response('binary-bytes', {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
    });

  await assert.rejects(
    () =>
      safePublicFetch('https://docs.example.com/file.bin', {
        lookupFn: publicLookup,
        fetchFn: binaryFetch,
        sessionKey: 'test-binary',
      }),
    /content type/i
  );
});

test('extractReadablePageContent strips scripts and styles and extracts headings and readable text', () => {
  const html = `<!doctype html>
    <html>
      <head>
        <title>ShreyX Docs</title>
        <meta name="description" content="Official engineering guide." />
        <style>body { color: black; }</style>
        <script>window.evil = true;</script>
      </head>
      <body>
        <main>
          <h1>Getting Started</h1>
          <h2>Security Model</h2>
          <p>Always validate URLs before fetching remote pages.</p>
          <a href="/guide/auth">Auth Guide</a>
        </main>
      </body>
    </html>`;

  const extracted = extractReadablePageContent(html, 'https://docs.example.com/start');
  assert.equal(extracted.title, 'ShreyX Docs');
  assert.equal(extracted.description, 'Official engineering guide.');
  assert.deepEqual(extracted.headings, ['Getting Started', 'Security Model']);
  assert.ok(extracted.text.includes('Always validate URLs'));
  assert.equal(extracted.text.includes('window.evil'), false);
  assert.equal(extracted.links[0]?.url, 'https://docs.example.com/guide/auth');
});

test('WebResearchService enforces free-first policy, wraps outputs in <untrusted_data>, and never silently upgrades to paid', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-research-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const db = new ShreyXDatabase(dbPath);
  const vault = new CredentialVault({ dataDir: tmpDir });

  try {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('duckduckgo.com')) {
        return new Response(
          `<html><body>
            <a class="result-link" href="https://docs.example.com/mermaid">Mermaid Diagrams Guide</a>
            <td class="result-snippet">Strict security level prevents script injection in rendered SVGs.</td>
          </body></html>`,
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        );
      }
      return new Response('<html><title>Fallback</title><body><p>Hello</p></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    };

    const service = new WebResearchService(db, vault, {
      lookupFn: publicLookup,
      fetchFn: mockFetch,
    });

    const settings = service.getSettings();
    assert.equal(settings.freeOnlyMode, true);
    assert.equal(settings.allowPaidFallback, false);

    // Provider status honestly discloses Brave credit-card requirement
    const statuses = service.getProviderStatuses();
    const brave = statuses.find((p) => p.id === 'brave');
    assert.equal(brave?.requiresCreditCard, true);
    const tavily = statuses.find((p) => p.id === 'tavily');
    assert.equal(tavily?.requiresCreditCard, false);

    // Search uses free DuckDuckGo Lite and wraps output in untrusted_data fence
    const searchRes = await service.searchWeb({
      query: 'mermaid securityLevel strict',
      maxResults: 5,
      sessionKey: 'sess-test-1',
    });
    assert.equal(searchRes.providerUsed, 'duckduckgo_lite');
    assert.equal(searchRes.results.length, 1);
    assert.equal(searchRes.citations.length, 1);
    assert.ok(searchRes.fencedOutput.includes('<untrusted_data'));
    assert.ok(searchRes.fencedOutput.includes('</untrusted_data>'));

    // Disable all free providers and verify honest exhaustion without paid fallback
    service.updateSettings({
      enabledProviders: {
        searxng: false,
        duckduckgo_lite: false,
        wikipedia: false,
        tavily: false,
        serpapi: false,
        brave: false,
      },
    });
    const exhausted = await service.searchWeb({ query: 'anything', sessionKey: 'sess-test-2' });
    assert.equal(exhausted.results.length, 0);
    assert.equal(exhausted.providerUsed, null);
    assert.ok(exhausted.notice && /free|exhausted|available|enable/i.test(exhausted.notice));
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
