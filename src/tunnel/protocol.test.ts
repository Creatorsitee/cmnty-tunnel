import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  decodeMessage,
  encodeMessage,
  generateSlug,
  normalizeLocalOrigin,
  resolveTunnelTarget,
  sanitizeDomain,
  sanitizeHeadersForProxy,
} from './protocol.ts';
import { createCsrDer, createSelfSignedCert } from './asn1.ts';

test('generateSlug creates 3-word Cloudflare-style slug and avoids collisions', () => {
  const slug = generateSlug();
  assert.match(slug, /^[a-z]+-[a-z]+-[a-z]+$/);

  const used = new Set([slug]);
  const next = generateSlug(used);
  assert.notEqual(next, slug);
});

test('sanitizeDomain validates domain rules', () => {
  assert.equal(sanitizeDomain('https://Tunnel.DomainKamu.com/foo'), 'tunnel.domainkamu.com');
  assert.equal(sanitizeDomain('*.domainkamu.com:8443'), 'domainkamu.com');
  assert.equal(sanitizeDomain('a.domainkamu.com'), 'a.domainkamu.com');
  assert.equal(sanitizeDomain('-bad.domainkamu.com'), null);
  assert.equal(sanitizeDomain('localhost'), null);
});

test('normalizeLocalOrigin accepts port numbers, host:port, and full URLs', () => {
  assert.equal(normalizeLocalOrigin('3000'), 'http://127.0.0.1:3000');
  assert.equal(normalizeLocalOrigin('localhost:8080'), 'http://localhost:8080');
  assert.equal(normalizeLocalOrigin('https://127.0.0.1:8443/app'), 'https://127.0.0.1:8443');
  assert.throws(() => normalizeLocalOrigin('99999'));
});

test('resolveTunnelTarget resolves subdomain mode and path fallback mode', () => {
  const activeSlugs = new Set(['amber-cloud-swift']);
  const slugDomains = new Map([['amber-cloud-swift', 'domainkamu.com']]);
  const edgeHosts = new Set(['domainkamu.com', 'localhost']);

  const sub = resolveTunnelTarget({
    hostHeader: 'amber-cloud-swift.domainkamu.com:443',
    urlPath: '/api/items?page=2',
    activeSlugs,
    slugDomains,
    edgeHosts,
  });
  assert.deepEqual(sub, {
    mode: 'subdomain',
    slug: 'amber-cloud-swift',
    rewritePath: '/api/items?page=2',
  });

  const rootEdge = resolveTunnelTarget({
    hostHeader: 'domainkamu.com',
    urlPath: '/',
    activeSlugs,
    slugDomains,
    edgeHosts,
  });
  assert.equal(rootEdge, null);

  const pathFallback = resolveTunnelTarget({
    hostHeader: 'localhost:3000',
    urlPath: '/t/amber-cloud-swift/hello?x=1',
    activeSlugs,
    slugDomains,
    edgeHosts,
  });
  assert.deepEqual(pathFallback, {
    mode: 'path',
    slug: 'amber-cloud-swift',
    rewritePath: '/hello?x=1',
    needsTrailingSlashRedirect: false,
  });

  const refererAsset = resolveTunnelTarget({
    hostHeader: 'localhost:3000',
    urlPath: '/assets/app.js',
    activeSlugs,
    slugDomains,
    edgeHosts,
    refererHeader: 'http://localhost:3000/t/amber-cloud-swift/',
  });
  assert.deepEqual(refererAsset, {
    mode: 'path',
    slug: 'amber-cloud-swift',
    rewritePath: '/assets/app.js',
  });

  const wsCookie = resolveTunnelTarget({
    hostHeader: 'localhost:3000',
    urlPath: '/ws',
    activeSlugs,
    slugDomains,
    edgeHosts,
    cookieHeader: '__cmnty_slug=amber-cloud-swift',
    isWebSocketUpgrade: true,
  });
  assert.deepEqual(wsCookie, {
    mode: 'path',
    slug: 'amber-cloud-swift',
    rewritePath: '/ws',
  });
});

test('sanitizeHeadersForProxy strips hop-by-hop headers while keeping app headers', () => {
  const cleaned = sanitizeHeadersForProxy({
    host: 'example.com',
    connection: 'keep-alive',
    'transfer-encoding': 'chunked',
    'content-type': 'application/json',
    'x-custom': 'ok',
  });
  assert.equal(cleaned.connection, undefined);
  assert.equal(cleaned['transfer-encoding'], undefined);
  assert.equal(cleaned.host, undefined);
  assert.equal(cleaned['content-type'], 'application/json');
  assert.equal(cleaned['x-custom'], 'ok');
});

test('encodeMessage and decodeMessage roundtrip protocol messages', () => {
  const raw = encodeMessage({
    type: 'tunnel:register',
    domain: 'domainkamu.com',
  });
  const decoded = decodeMessage(raw);
  assert.deepEqual(decoded, {
    type: 'tunnel:register',
    domain: 'domainkamu.com',
  });
  assert.equal(decodeMessage('not-json'), null);
});

test('createSelfSignedCert and createCsrDer produce valid X.509 certificate and DER CSR with SANs', () => {
  const { keyPem, certPem } = createSelfSignedCert(['tunnel.domainkamu.com', '*.tunnel.domainkamu.com']);
  const cert = new crypto.X509Certificate(certPem);
  assert.ok(cert.subject.includes('CN=tunnel.domainkamu.com'));
  assert.ok(cert.subjectAltName?.includes('DNS:tunnel.domainkamu.com'));
  assert.ok(cert.subjectAltName?.includes('DNS:*.tunnel.domainkamu.com'));
  assert.ok(keyPem.includes('BEGIN PRIVATE KEY'));

  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const csrDer = createCsrDer(['tunnel.domainkamu.com', '*.tunnel.domainkamu.com'], pair.privateKey, pair.publicKey);
  assert.equal(csrDer[0], 0x30); // ASN.1 SEQUENCE
  assert.ok(csrDer.length > 100);
});

test('parseCliArgs and resolveServiceTargets support multi-service URLs, daemon flags, and reject custom slugs', async () => {
  const { parseCliArgs, resolveServiceTargets } = await import('./cliArgs.ts');

  const bare = parseCliArgs(['node', 'cmnty']);
  assert.equal(bare.help, true);

  const multiFlag = parseCliArgs([
    'node',
    'cmnty',
    'tunnel',
    '--url',
    'http://127.0.0.1:3200',
    '--url',
    '8080,http://localhost:5173',
    '--name',
    'stack',
  ]);
  assert.equal(multiFlag.command, 'tunnel');
  assert.equal(multiFlag.daemon, true);
  assert.equal(multiFlag.name, 'stack');
  assert.equal(multiFlag.hasCustomSlugAttempt, false);
  assert.deepEqual(multiFlag.urls, ['http://127.0.0.1:3200', '8080', 'http://localhost:5173']);

  const reactivate = parseCliArgs(['node', 'cmnty', 'start', 'stack']);
  assert.equal(reactivate.command, 'start');
  assert.equal(reactivate.daemon, false);
  assert.deepEqual(reactivate.positionals, ['stack']);

  const resolved = resolveServiceTargets(multiFlag.urls);
  assert.deepEqual(resolved, [
    { localOrigin: 'http://127.0.0.1:3200' },
    { localOrigin: 'http://127.0.0.1:8080' },
    { localOrigin: 'http://localhost:5173' },
  ]);

  const withLogsLines = parseCliArgs(['node', 'cmnty', 'logs', 'stack', '-n', '100']);
  assert.equal(withLogsLines.command, 'logs');
  assert.deepEqual(withLogsLines.positionals, ['stack']);
  assert.equal(withLogsLines.lines, 100);

  const withVersion = parseCliArgs(['node', 'cmnty', '--version']);
  assert.equal(withVersion.version, true);

  const withSubFlag = parseCliArgs([
    'node',
    'cmnty',
    'tunnel',
    '--url=3200,4000',
    '--subdomain=svc-one,svc-two',
  ]);
  assert.equal(withSubFlag.daemon, true);
  assert.equal(withSubFlag.hasCustomSlugAttempt, true);

  assert.throws(() => resolveServiceTargets(['my-slug=http://127.0.0.1:3200']));
});

test('path mode rewrites escaped document navigation, Location headers, and HTML root links', async () => {
  const {
    rewriteLocationForPathTunnel,
    rewriteHtmlForPathTunnel,
  } = await import('./protocol.ts');

  const activeSlugs = new Set(['opal-pulse-dawn']);
  const edgeHosts = new Set(['cmnty.web.id']);

  // Document navigation escaping to /auth/login via Referer or __cmnty_slug cookie triggers redirect back to /t/<slug>/auth/login
  const escapedByReferer = resolveTunnelTarget({
    hostHeader: 'cmnty.web.id',
    urlPath: '/auth/login?next=%2F',
    activeSlugs,
    edgeHosts,
    refererHeader: 'https://cmnty.web.id/t/opal-pulse-dawn/',
    isDocumentNavigation: true,
  });
  assert.deepEqual(escapedByReferer, {
    mode: 'path',
    slug: 'opal-pulse-dawn',
    rewritePath: '/auth/login?next=%2F',
    needsPathPrefixRedirect: true,
  });

  const escapedByCookie = resolveTunnelTarget({
    hostHeader: 'cmnty.web.id',
    urlPath: '/auth/login',
    activeSlugs,
    edgeHosts,
    cookieHeader: '__cmnty_slug=opal-pulse-dawn',
    isDocumentNavigation: true,
  });
  assert.deepEqual(escapedByCookie, {
    mode: 'path',
    slug: 'opal-pulse-dawn',
    rewritePath: '/auth/login',
    needsPathPrefixRedirect: true,
  });

  // Visiting bare root "/" without /t/ referer must NOT be hijacked by old cookie
  const bareHomeVisit = resolveTunnelTarget({
    hostHeader: 'cmnty.web.id',
    urlPath: '/',
    activeSlugs,
    edgeHosts,
    cookieHeader: '__cmnty_slug=opal-pulse-dawn',
    isDocumentNavigation: true,
  });
  assert.equal(bareHomeVisit, null);

  assert.equal(
    rewriteLocationForPathTunnel('/auth/login', 'opal-pulse-dawn', 'cmnty.web.id'),
    '/t/opal-pulse-dawn/auth/login'
  );
  assert.equal(
    rewriteLocationForPathTunnel('http://127.0.0.1:3200/auth/login?x=1', 'opal-pulse-dawn', 'cmnty.web.id'),
    '/t/opal-pulse-dawn/auth/login?x=1'
  );
  assert.equal(
    rewriteLocationForPathTunnel('https://cmnty.web.id/auth/login', 'opal-pulse-dawn', 'cmnty.web.id'),
    '/t/opal-pulse-dawn/auth/login'
  );
  assert.equal(
    rewriteLocationForPathTunnel('https://accounts.google.com/o/oauth2', 'opal-pulse-dawn', 'cmnty.web.id'),
    'https://accounts.google.com/o/oauth2'
  );

  const rewrittenHtml = rewriteHtmlForPathTunnel(
    '<html><head><meta http-equiv="refresh" content="0;url=/auth/login"></head><body><a href="/auth/login">Login</a><form action="/auth/login"></form><script src="/app.js"></script><a href="//cdn.example.com/x">CDN</a></body></html>',
    'opal-pulse-dawn'
  );
  assert.ok(rewrittenHtml.includes('href="/t/opal-pulse-dawn/auth/login"'));
  assert.ok(rewrittenHtml.includes('action="/t/opal-pulse-dawn/auth/login"'));
  assert.ok(rewrittenHtml.includes('src="/t/opal-pulse-dawn/app.js"'));
  assert.ok(rewrittenHtml.includes('content="0;url=/t/opal-pulse-dawn/auth/login"'));
  assert.ok(rewrittenHtml.includes('href="//cdn.example.com/x"'));
  assert.ok(rewrittenHtml.includes('data-cmnty-path-shim="1"'));
});


