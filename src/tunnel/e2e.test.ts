import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import WebSocket, { WebSocketServer } from 'ws';
import { TunnelRegistry } from './registry.ts';
import { attachTunnelWebSocketUpgrade, createTunnelEdgeMiddleware } from './edgeServer.ts';
import { CmntyTunnelClient } from './client.ts';
import { AcmeCertificateManager } from './acme.ts';

function listenServer(server: http.Server | https.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve(addr.port);
      }
    });
  });
}

function closeServer(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('End-to-end QuickTunnel proxies HTTP GET/POST, custom domain Host header, /t/:slug fallback, and WebSockets', async () => {
  // 1. Start local origin server
  const localApp = express();
  localApp.use(express.json());
  localApp.get('/', (_req, res) => {
    res.setHeader('x-local-origin', 'yes');
    res.send('<h1>Local Web App</h1>');
  });
  localApp.get('/assets/app.js', (_req, res) => {
    res.type('application/javascript').send('console.log("tunneled-asset");');
  });
  localApp.get('/redirect-test', (_req, res) => {
    res.redirect('/dashboard');
  });
  localApp.post('/api/echo', (req, res) => {
    res.status(201).json({
      received: req.body,
      forwardedProto: req.headers['x-forwarded-proto'],
      tunnelSlug: req.headers['x-tunnel-slug'],
    });
  });

  const localHttp = http.createServer(localApp);
  const localWss = new WebSocketServer({ server: localHttp, path: '/ws-echo' });
  localWss.on('connection', (ws) => {
    ws.on('message', (data) => {
      ws.send(`echo:${data.toString()}`);
    });
  });
  const localPort = await listenServer(localHttp);

  // 2. Start Edge Relay server
  const edgeApp = express();
  const registry = new TunnelRegistry({ defaultDomain: 'domainkamu.com' });
  edgeApp.use(
    createTunnelEdgeMiddleware({
      registry,
      edgeHosts: ['127.0.0.1', 'localhost', 'domainkamu.com'],
    })
  );
  edgeApp.get('/', (_req, res) => {
    res.status(200).send('EDGE_ROOT');
  });

  const edgeHttp = http.createServer(edgeApp);
  attachTunnelWebSocketUpgrade(edgeHttp, {
    registry,
    edgeHosts: ['127.0.0.1', 'localhost', 'domainkamu.com'],
  });
  const edgePort = await listenServer(edgeHttp);

  // 3. Connect CmntyTunnelClient
  const client = new CmntyTunnelClient({
    localUrl: `http://127.0.0.1:${localPort}`,
    edgeUrl: `ws://127.0.0.1:${edgePort}/_tunnel/connect`,
    domain: 'domainkamu.com',
    subdomain: 'my-local-site',
    reconnect: false,
  });

  try {
    const info = await client.connect();
    assert.equal(info.slug, 'my-local-site');
    assert.equal(info.domain, 'domainkamu.com');
    assert.equal(info.url, 'https://my-local-site.domainkamu.com');

    // Bare root remains non-tunneled Edge root
    const rootRes = await fetch(`http://127.0.0.1:${edgePort}/`);
    assert.equal(await rootRes.text(), 'EDGE_ROOT');

    // Health endpoint reflects active tunnel
    const healthRes = await fetch(`http://127.0.0.1:${edgePort}/_tunnel/health`);
    const health = (await healthRes.json()) as { ok: boolean; activeTunnels: number };
    assert.equal(health.ok, true);
    assert.equal(health.activeTunnels, 1);

    // Subdomain Host header routing (simulates *.domainkamu.com hitting the Edge)
    const subGetBody = await new Promise<{ status: number; body: string; header: string | undefined }>(
      (resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: edgePort,
            path: '/',
            method: 'GET',
            headers: {
              Host: 'my-local-site.domainkamu.com',
              'X-Forwarded-Proto': 'https',
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({
                status: res.statusCode || 0,
                body: Buffer.concat(chunks).toString('utf8'),
                header: res.headers['x-local-origin'] as string | undefined,
              })
            );
          }
        );
        req.on('error', reject);
        req.end();
      }
    );
    assert.equal(subGetBody.status, 200);
    assert.equal(subGetBody.body, '<h1>Local Web App</h1>');
    assert.equal(subGetBody.header, 'yes');

    // Path fallback routing + Referer root-relative asset + Location redirect rewrite
    const assetRes = await fetch(`http://127.0.0.1:${edgePort}/assets/app.js`, {
      headers: { Referer: `http://127.0.0.1:${edgePort}/t/my-local-site/` },
    });
    assert.equal(assetRes.status, 200);
    assert.equal(await assetRes.text(), 'console.log("tunneled-asset");');

    const redirRes = await fetch(`http://127.0.0.1:${edgePort}/t/my-local-site/redirect-test`, {
      redirect: 'manual',
    });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.get('location'), '/t/my-local-site/dashboard');

    const postRes = await fetch(`http://127.0.0.1:${edgePort}/t/my-local-site/api/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    });
    assert.equal(postRes.status, 201);
    const postJson = (await postRes.json()) as {
      received: { hello: string };
      tunnelSlug: string;
    };
    assert.deepEqual(postJson.received, { hello: 'world' });
    assert.equal(postJson.tunnelSlug, 'my-local-site');

    // WebSocket proxying through tunnel
    const wsReply = await new Promise<string>((resolve, reject) => {
      const visitorWs = new WebSocket(`ws://127.0.0.1:${edgePort}/t/my-local-site/ws-echo`);
      visitorWs.on('open', () => visitorWs.send('ping-tunnel'));
      visitorWs.on('message', (data) => {
        visitorWs.close();
        resolve(data.toString());
      });
      visitorWs.on('error', reject);
    });
    assert.equal(wsReply, 'echo:ping-tunnel');
  } finally {
    await client.close();
    localWss.close();
    await closeServer(edgeHttp);
    await closeServer(localHttp);
  }
});

test('Auto-HTTPS SNI server serves TLS via AcmeCertificateManager', async () => {
  const tmpCertDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-certs-'));
  const acme = new AcmeCertificateManager({
    certDir: tmpCertDir,
    allowSelfSignedFallback: true,
    staging: true,
  });

  // Pre-seed HTTP-01 challenge check
  acme.setHttp01Challenge('test-token-123', 'test-token-123.thumbprint');
  assert.equal(acme.getHttp01ChallengeResponse('test-token-123'), 'test-token-123.thumbprint');
  acme.clearHttp01Challenge('test-token-123');
  assert.equal(acme.getHttp01ChallengeResponse('test-token-123'), undefined);

  const httpsServer = https.createServer(
    {
      SNICallback: (servername, cb) => {
        acme
          .getSecureContext(servername || 'demo.domainkamu.com')
          .then((ctx) => cb(null, ctx))
          .catch((err) => cb(err as Error));
      },
    },
    (_req, res) => {
      res.statusCode = 200;
      res.end('TLS_OK');
    }
  );

  const tlsPort = await listenServer(httpsServer);
  try {
    const body = await new Promise<string>((resolve, reject) => {
      const req = https.request(
        {
          hostname: '127.0.0.1',
          port: tlsPort,
          path: '/',
          servername: 'demo.domainkamu.com',
          rejectUnauthorized: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(body, 'TLS_OK');
  } finally {
    await closeServer(httpsServer);
    fs.rmSync(tmpCertDir, { recursive: true, force: true });
  }
});

test('Edge Server serves install.sh, embeds default Edge URL, and auto-assigns random subdomain on owner domain', async () => {
  const { execFileSync } = await import('node:child_process');
  const edgeApp = express();
  const registry = new TunnelRegistry({ defaultDomain: 'try.domainku.id' });
  edgeApp.use(createTunnelEdgeMiddleware({ registry, edgeHosts: ['127.0.0.1'] }));
  const edgeHttp = http.createServer(edgeApp);
  attachTunnelWebSocketUpgrade(edgeHttp, { registry, edgeHosts: ['127.0.0.1'] });
  const edgePort = await listenServer(edgeHttp);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-cli-'));
  const zeroConfigClient = new CmntyTunnelClient({
    localUrl: 'http://127.0.0.1:1',
    edgeUrl: `ws://127.0.0.1:${edgePort}/_tunnel/connect`,
    reconnect: false,
  });

  try {
    // Client passes NO domain and NO subdomain -> gets real-time random subdomain under try.domainku.id
    const regInfo = await zeroConfigClient.connect();
    assert.match(regInfo.slug, /^[a-z]+-[a-z]+-[a-z]+$/);
    assert.equal(regInfo.domain, 'try.domainku.id');
    assert.equal(regInfo.url, `https://${regInfo.slug}.try.domainku.id`);

    const installRes = await fetch(`http://127.0.0.1:${edgePort}/_tunnel/install.sh`);
    assert.equal(installRes.status, 200);
    const installScript = await installRes.text();
    assert.ok(installScript.includes('#!/usr/bin/env bash'));
    assert.ok(installScript.includes(`ws://127.0.0.1:${edgePort}/_tunnel/connect`));

    const statusRes = await fetch(`http://127.0.0.1:${edgePort}/_tunnel/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { ok: boolean; activeCount: number; tunnels?: unknown };
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.activeCount, 1);
    assert.equal(statusJson.tunnels, undefined);

    const bundleRes = await fetch(`http://127.0.0.1:${edgePort}/_tunnel/cmntytunnel.cjs`);
    assert.equal(bundleRes.status, 200);
    const bundleCode = await bundleRes.text();
    assert.ok(bundleCode.startsWith('#!/usr/bin/env node'));
    assert.ok(bundleCode.includes(`ws://127.0.0.1:${edgePort}/_tunnel/connect`));
    // Security check: public CLI bundle must NOT contain server/ACME/Edge code
    assert.equal(bundleCode.includes('AcmeCertificateManager'), false);
    assert.equal(bundleCode.includes('TunnelRegistry'), false);
    assert.equal(bundleCode.includes('startStandaloneEdgeServer'), false);
    assert.equal(bundleCode.includes('--cf-token'), false);

    const bundleFile = path.join(tmpDir, 'cmntytunnel.cjs');
    fs.writeFileSync(bundleFile, bundleCode, { mode: 0o755 });

    const helpOut = execFileSync(process.execPath, [bundleFile, '--help'], { encoding: 'utf8' });
    assert.ok(helpOut.includes('Cmnty Tunnel CLI'));
    assert.equal(helpOut.includes('cmnty edge'), false);
  } finally {
    await zeroConfigClient.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await closeServer(edgeHttp);
  }
});
