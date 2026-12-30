import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { createCsrDer, createSelfSignedCert } from './asn1.ts';

const LETS_ENCRYPT_PROD = 'https://acme-v02.api.letsencrypt.org/directory';
const LETS_ENCRYPT_STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory';

export interface AcmeManagerOptions {
  certDir: string;
  email?: string;
  staging?: boolean;
  cloudflareDnsToken?: string;
  allowSelfSignedFallback?: boolean;
}

interface AcmeDirectory {
  newNonce: string;
  newAccount: string;
  newOrder: string;
}

interface StoredCert {
  keyPem: string;
  certPem: string;
  expiresAt: number;
  domains: string[];
}

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export class AcmeCertificateManager {
  private readonly certDir: string;
  private readonly email: string;
  private readonly directoryUrl: string;
  private readonly cloudflareDnsToken?: string;
  private readonly allowSelfSignedFallback: boolean;
  private readonly httpChallenges = new Map<string, string>();
  private readonly contexts = new Map<string, tls.SecureContext>();
  private readonly inflight = new Map<string, Promise<StoredCert>>();
  private directoryCache: AcmeDirectory | null = null;
  private accountKey: { privateKey: crypto.KeyObject; publicKey: crypto.KeyObject } | null = null;
  private accountKid: string | null = null;

  constructor(options: AcmeManagerOptions) {
    this.certDir = options.certDir;
    this.email = options.email || 'admin@localhost';
    this.directoryUrl = options.staging ? LETS_ENCRYPT_STAGING : LETS_ENCRYPT_PROD;
    this.cloudflareDnsToken = options.cloudflareDnsToken;
    this.allowSelfSignedFallback = options.allowSelfSignedFallback ?? true;
    fs.mkdirSync(this.certDir, { recursive: true });
  }

  getHttp01ChallengeResponse(token: string): string | undefined {
    return this.httpChallenges.get(token);
  }

  setHttp01Challenge(token: string, keyAuthorization: string): void {
    this.httpChallenges.set(token, keyAuthorization);
  }

  clearHttp01Challenge(token: string): void {
    this.httpChallenges.delete(token);
  }

  async ensureCertificate(domain: string, includeWildcard = false): Promise<StoredCert> {
    const normalized = domain.trim().toLowerCase().replace(/^\*\./, '');
    const domains = includeWildcard ? [normalized, `*.${normalized}`] : [normalized];
    const cacheKey = domains.join(',');

    const existing = this.inflight.get(cacheKey);
    if (existing) return existing;

    const promise = this.loadOrIssueCertificate(normalized, domains).finally(() => {
      this.inflight.delete(cacheKey);
    });
    this.inflight.set(cacheKey, promise);
    return promise;
  }

  async getSecureContext(servername: string): Promise<tls.SecureContext> {
    const normalized = servername.trim().toLowerCase();
    const cached = this.contexts.get(normalized);
    if (cached) return cached;

    const parts = normalized.split('.');
    const parentDomain = parts.length > 2 ? parts.slice(1).join('.') : normalized;
    const wildcardKey = `*.${parentDomain}`;

    const wildcardCtx = this.contexts.get(wildcardKey);
    if (wildcardCtx) return wildcardCtx;

    const diskWildcard = this.readCertFromDisk(parentDomain);
    if (diskWildcard && diskWildcard.expiresAt > Date.now() + 7 * 86_400_000) {
      const ctx = tls.createSecureContext({ key: diskWildcard.keyPem, cert: diskWildcard.certPem });
      this.contexts.set(normalized, ctx);
      return ctx;
    }

    const stored = await this.ensureCertificate(normalized, false);
    const ctx = tls.createSecureContext({ key: stored.keyPem, cert: stored.certPem });
    this.contexts.set(normalized, ctx);
    return ctx;
  }

  private certPaths(domain: string) {
    const safeName = domain.replace(/[^a-z0-9.-]/gi, '_');
    const dir = path.join(this.certDir, safeName);
    return {
      dir,
      keyPath: path.join(dir, 'privkey.pem'),
      certPath: path.join(dir, 'fullchain.pem'),
    };
  }

  private readCertFromDisk(domain: string): StoredCert | null {
    const { keyPath, certPath } = this.certPaths(domain);
    if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
      return null;
    }
    try {
      const keyPem = fs.readFileSync(keyPath, 'utf8');
      const certPem = fs.readFileSync(certPath, 'utf8');
      const x509 = new crypto.X509Certificate(certPem);
      const expiresAt = Date.parse(x509.validTo);
      return { keyPem, certPem, expiresAt, domains: [domain] };
    } catch {
      return null;
    }
  }

  private saveCertToDisk(domain: string, keyPem: string, certPem: string): StoredCert {
    const { dir, keyPath, certPath } = this.certPaths(domain);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(keyPath, keyPem, { mode: 0o600 });
    fs.writeFileSync(certPath, certPem, { mode: 0o644 });
    const x509 = new crypto.X509Certificate(certPem);
    return {
      keyPem,
      certPem,
      expiresAt: Date.parse(x509.validTo),
      domains: [domain],
    };
  }

  private async loadOrIssueCertificate(primaryDomain: string, domains: string[]): Promise<StoredCert> {
    const diskCert = this.readCertFromDisk(primaryDomain);
    const thirtyDaysMs = 30 * 86_400_000;
    if (diskCert && diskCert.expiresAt > Date.now() + thirtyDaysMs) {
      return diskCert;
    }

    try {
      const issued = await this.issueWithAcme(domains);
      return this.saveCertToDisk(primaryDomain, issued.keyPem, issued.certPem);
    } catch (err) {
      if (!this.allowSelfSignedFallback) {
        throw err;
      }
      const selfSigned = createSelfSignedCert(domains);
      return this.saveCertToDisk(primaryDomain, selfSigned.keyPem, selfSigned.certPem);
    }
  }

  private getOrCreateAccountKey() {
    if (this.accountKey) return this.accountKey;
    const accountPath = path.join(this.certDir, 'acme-account.pem');
    if (fs.existsSync(accountPath)) {
      const pem = fs.readFileSync(accountPath, 'utf8');
      const privateKey = crypto.createPrivateKey(pem);
      const publicKey = crypto.createPublicKey(privateKey);
      this.accountKey = { privateKey, publicKey };
      return this.accountKey;
    }
    const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    fs.writeFileSync(accountPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, {
      mode: 0o600,
    });
    this.accountKey = pair;
    return pair;
  }

  private getJwk() {
    const { publicKey } = this.getOrCreateAccountKey();
    const jwk = publicKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string; y: string };
    return { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
  }

  private getThumbprint(): string {
    const jwk = this.getJwk();
    const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
    return base64Url(crypto.createHash('sha256').update(canonical).digest());
  }

  private async getDirectory(): Promise<AcmeDirectory> {
    if (this.directoryCache) return this.directoryCache;
    const res = await fetch(this.directoryUrl);
    if (!res.ok) throw new Error(`ACME directory fetch failed: ${res.status}`);
    this.directoryCache = (await res.json()) as AcmeDirectory;
    return this.directoryCache;
  }

  private async getNonce(): Promise<string> {
    const dir = await this.getDirectory();
    const res = await fetch(dir.newNonce, { method: 'HEAD' });
    const nonce = res.headers.get('replay-nonce');
    if (!nonce) throw new Error('ACME server did not return replay-nonce');
    return nonce;
  }

  private async signedPost(url: string, payload: unknown, useJwk = false): Promise<Response> {
    const nonce = await this.getNonce();
    const { privateKey } = this.getOrCreateAccountKey();
    const protectedHeader: Record<string, unknown> = {
      alg: 'ES256',
      nonce,
      url,
    };
    if (useJwk || !this.accountKid) {
      protectedHeader.jwk = this.getJwk();
    } else {
      protectedHeader.kid = this.accountKid;
    }

    const protectedB64 = base64Url(JSON.stringify(protectedHeader));
    const payloadB64 = payload === null ? '' : base64Url(JSON.stringify(payload));
    const signingInput = `${protectedB64}.${payloadB64}`;

    const signature = crypto.sign('SHA256', Buffer.from(signingInput), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });

    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/jose+json' },
      body: JSON.stringify({
        protected: protectedB64,
        payload: payloadB64,
        signature: base64Url(signature),
      }),
    });
  }

  private async ensureAccount(): Promise<string> {
    if (this.accountKid) return this.accountKid;
    const dir = await this.getDirectory();
    const res = await this.signedPost(
      dir.newAccount,
      {
        termsOfServiceAgreed: true,
        contact: [`mailto:${this.email}`],
      },
      true
    );
    if (!res.ok) {
      throw new Error(`ACME account registration failed: ${res.status} ${await res.text()}`);
    }
    const kid = res.headers.get('location');
    if (!kid) throw new Error('ACME account response missing location header');
    this.accountKid = kid;
    return kid;
  }

  private async issueWithAcme(domains: string[]): Promise<{ keyPem: string; certPem: string }> {
    await this.ensureAccount();
    const dir = await this.getDirectory();
    const thumbprint = this.getThumbprint();

    const orderRes = await this.signedPost(dir.newOrder, {
      identifiers: domains.map((value) => ({ type: 'dns', value })),
    });
    if (!orderRes.ok) {
      throw new Error(`ACME newOrder failed: ${orderRes.status} ${await orderRes.text()}`);
    }
    const order = (await orderRes.json()) as {
      authorizations: string[];
      finalize: string;
      status: string;
    };
    const orderUrl = orderRes.headers.get('location') || '';

    for (const authzUrl of order.authorizations) {
      const authzRes = await this.signedPost(authzUrl, null);
      const authz = (await authzRes.json()) as {
        identifier: { value: string };
        status: string;
        challenges: Array<{ type: string; url: string; token: string }>;
      };

      if (authz.status === 'valid') continue;

      const dnsChallenge = authz.challenges.find((c) => c.type === 'dns-01');
      const httpChallenge = authz.challenges.find((c) => c.type === 'http-01');

      if (this.cloudflareDnsToken && dnsChallenge) {
        const keyAuth = `${dnsChallenge.token}.${thumbprint}`;
        const txtValue = base64Url(crypto.createHash('sha256').update(keyAuth).digest());
        const recordName = `_acme-challenge.${authz.identifier.value.replace(/^\*\./, '')}`;
        const cleanup = await this.createCloudflareTxtRecord(recordName, txtValue);
        try {
          await new Promise((r) => setTimeout(r, 4000));
          await this.signedPost(dnsChallenge.url, {});
          await this.pollAuthorization(authzUrl);
        } finally {
          await cleanup();
        }
      } else if (httpChallenge) {
        const keyAuth = `${httpChallenge.token}.${thumbprint}`;
        this.setHttp01Challenge(httpChallenge.token, keyAuth);
        try {
          await this.signedPost(httpChallenge.url, {});
          await this.pollAuthorization(authzUrl);
        } finally {
          this.clearHttp01Challenge(httpChallenge.token);
        }
      } else {
        throw new Error(`No supported ACME challenge available for ${authz.identifier.value}`);
      }
    }

    const leafPair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const csrDer = createCsrDer(domains, leafPair.privateKey, leafPair.publicKey);
    const finalizeRes = await this.signedPost(order.finalize, {
      csr: base64Url(csrDer),
    });
    if (!finalizeRes.ok) {
      throw new Error(`ACME finalize failed: ${finalizeRes.status} ${await finalizeRes.text()}`);
    }

    let certUrl = ((await finalizeRes.json()) as { certificate?: string }).certificate;
    for (let i = 0; i < 15 && !certUrl && orderUrl; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const checkRes = await this.signedPost(orderUrl, null);
      const checkJson = (await checkRes.json()) as { status: string; certificate?: string };
      if (checkJson.certificate) {
        certUrl = checkJson.certificate;
        break;
      }
      if (checkJson.status === 'invalid') {
        throw new Error('ACME order became invalid');
      }
    }
    if (!certUrl) throw new Error('ACME order did not yield certificate URL');

    const certRes = await this.signedPost(certUrl, null);
    if (!certRes.ok) {
      throw new Error(`ACME certificate download failed: ${certRes.status}`);
    }
    const certPem = await certRes.text();
    const keyPem = leafPair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    return { keyPem, certPem };
  }

  private async pollAuthorization(authzUrl: string): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const res = await this.signedPost(authzUrl, null);
      const data = (await res.json()) as { status: string };
      if (data.status === 'valid') return;
      if (data.status === 'invalid') {
        throw new Error(`ACME authorization invalid: ${JSON.stringify(data)}`);
      }
    }
    throw new Error('ACME authorization timed out');
  }

  private async createCloudflareTxtRecord(fqdn: string, txtValue: string): Promise<() => Promise<void>> {
    if (!this.cloudflareDnsToken) {
      throw new Error('CLOUDFLARE_DNS_TOKEN is not configured.');
    }
    const parts = fqdn.split('.');
    const rootDomain = parts.slice(-2).join('.');
    const zoneRes = await fetch(`https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(rootDomain)}`, {
      headers: { Authorization: `Bearer ${this.cloudflareDnsToken}` },
    });
    const zoneJson = (await zoneRes.json()) as { result?: Array<{ id: string }> };
    const zoneId = zoneJson.result?.[0]?.id;
    if (!zoneId) {
      throw new Error(`Cloudflare zone not found for ${rootDomain}`);
    }

    const createRes = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.cloudflareDnsToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'TXT',
        name: fqdn,
        content: txtValue,
        ttl: 60,
      }),
    });
    const createJson = (await createRes.json()) as { success: boolean; result?: { id: string } };
    if (!createJson.success || !createJson.result?.id) {
      throw new Error(`Failed to create Cloudflare DNS TXT record for ${fqdn}`);
    }
    const recordId = createJson.result.id;

    return async () => {
      await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records/${recordId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.cloudflareDnsToken}` },
      }).catch(() => undefined);
    };
  }
}
