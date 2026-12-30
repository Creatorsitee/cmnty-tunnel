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
  sanitizeSubdomain,
} from './protocol.ts';
import { createCsrDer, createSelfSignedCert } from './asn1.ts';

test('generateSlug creates 3-word Cloudflare-style slug and avoids collisions', () => {
  const slug = generateSlug();
  assert.match(slug, /^[a-z]+-[a-z]+-[a-z]+$/);

  const used = new Set([slug]);
  const next = generateSlug(used);
  assert.notEqual(next, slug);
});

test('sanitizeSubdomain and sanitizeDomain validate DNS rules', () => {
  assert.equal(sanitizeSubdomain('My-App-01'), 'my-app-01');
  assert.equal(sanitizeSubdomain('-invalid'), null);
  assert.equal(sanitizeSubdomain('a'), null);
  assert.equal(sanitizeSubdomain('bad_sub'), null);

  assert.equal(sanitizeDomain('https://Tunnel.DomainKamu.com/foo'), 'tunnel.domainkamu.com');
  assert.equal(sanitizeDomain('*.domainkamu.com:8443'), 'domainkamu.com');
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
    subdomain: 'demo-app',
  });
  const decoded = decodeMessage(raw);
  assert.deepEqual(decoded, {
    type: 'tunnel:register',
    domain: 'domainkamu.com',
    subdomain: 'demo-app',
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
