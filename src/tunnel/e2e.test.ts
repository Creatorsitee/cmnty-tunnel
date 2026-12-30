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
    res.send('<h1>Local Web App</h1><a href="/auth/login">Login</a>');
  });
  localApp.get('/auth/login', (_req, res) => {
    res.send('<form action="/auth/login"><button type="submit">Go</button></form>');
  });
  localApp.get('/assets/app.js', (_req, res) => {
    res.type('application/javascript').send('console.log("tunneled-asset");');
  });
  localApp.get('/redirect-test', (_req, res) => {
    res.redirect('/dashboard');
  });
  localApp.get('/redirect-abs', (_req, res) => {
    res.redirect(`http://127.0.0.1:${localPort}/auth/login`);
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

  // 3. Connect CmntyTunnelClient (always receives a random slug)
  const client = new CmntyTunnelClient({
    localUrl: `http://127.0.0.1:${localPort}`,
    edgeUrl: `ws://127.0.0.1:${edgePort}/_tunnel/connect`,
    domain: 'domainkamu.com',
    reconnect: false,
  });

  try {
    const info = await client.connect();
    const slug = info.slug;
    assert.match(slug, /^[a-z]+-[a-z]+-[a-z]+$/);
    assert.equal(info.domain, 'domainkamu.com');
    assert.equal(info.url, `https://${slug}.domainkamu.com`);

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
              Host: `${slug}.domainkamu.com`,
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
    assert.equal(subGetBody.body, '<h1>Local Web App</h1><a href="/auth/login">Login</a>');
    assert.equal(subGetBody.header, 'yes');

    // Path fallback HTML rewriting + Referer root-relative asset + Location & escaped doc redirect
    const pathHtmlRes = await fetch(`http://127.0.0.1:${edgePort}/t/${slug}/`);
    const pathHtml = await pathHtmlRes.text();
    assert.ok(pathHtml.includes(`href="/t/${slug}/auth/login"`));
    assert.ok(pathHtml.includes('data-cmnty-path-shim="1"'));

    const assetRes = await fetch(`http://127.0.0.1:${edgePort}/assets/app.js`, {
      headers: { Referer: `http://127.0.0.1:${edgePort}/t/${slug}/` },
    });
    assert.equal(assetRes.status, 200);
    assert.equal(await assetRes.text(), 'console.log("tunneled-asset");');

    const redirRes = await fetch(`http://127.0.0.1:${edgePort}/t/${slug}/redirect-test`, {
      redirect: 'manual',
    });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.get('location'), `/t/${slug}/dashboard`);

    const absRedirRes = await fetch(`http://127.0.0.1:${edgePort}/t/${slug}/redirect-abs`, {
      redirect: 'manual',
    });
    assert.equal(absRedirRes.status, 302);
    assert.equal(absRedirRes.headers.get('location'), `/t/${slug}/auth/login`);

    const escapedNavRes = await fetch(`http://127.0.0.1:${edgePort}/auth/login`, {
      redirect: 'manual',
      headers: {
        'Sec-Fetch-Dest': 'document',
        Referer: `http://127.0.0.1:${edgePort}/t/${slug}/`,
      },
    });
    assert.equal(escapedNavRes.status, 302);
    assert.equal(escapedNavRes.headers.get('location'), `/t/${slug}/auth/login`);

    const postRes = await fetch(`http://127.0.0.1:${edgePort}/t/${slug}/api/echo`, {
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
    assert.equal(postJson.tunnelSlug, slug);

    // WebSocket proxying through tunnel
    const wsReply = await new Promise<string>((resolve, reject) => {
      const visitorWs = new WebSocket(`ws://127.0.0.1:${edgePort}/t/${slug}/ws-echo`);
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
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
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

    const { stdout: helpOut } = await execFileAsync(process.execPath, [bundleFile, '--help'], {
      encoding: 'utf8',
    });
    assert.ok(helpOut.includes('Cmnty Tunnel CLI'));
    assert.equal(helpOut.includes('Gateway'), false);
    assert.equal(helpOut.includes('--subdomain'), false);
    assert.equal(helpOut.includes('cmnty edge'), false);

    const { stdout: verOut } = await execFileAsync(process.execPath, [bundleFile, '--version'], {
      encoding: 'utf8',
    });
    assert.ok(verOut.includes('Cmnty Tunnel CLI v'));

    await assert.rejects(
      execFileAsync(process.execPath, [bundleFile, 'start', '--url', '3200'], {
        encoding: 'utf8',
      })
    );

    await assert.rejects(
      execFileAsync(process.execPath, [bundleFile, 'tunnel', '--url', '3200', '--subdomain', 'custom'], {
        encoding: 'utf8',
      })
    );

    // Multi-service background daemon mode test via bundled CLI (random slugs only)
    const svcApp1 = express();
    svcApp1.get('/', (_req, res) => res.type('text/plain').send('SERVICE_ONE_OK'));
    const svcApp2 = express();
    svcApp2.get('/', (_req, res) => res.type('text/plain').send('SERVICE_TWO_OK'));
    const svcHttp1 = http.createServer(svcApp1);
    const svcHttp2 = http.createServer(svcApp2);
    const port1 = await listenServer(svcHttp1);
    const port2 = await listenServer(svcHttp2);
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-home-'));
    let daemonPid: number | null = null;

    try {
      const { stdout: tunnelOut } = await execFileAsync(
        process.execPath,
        [
          bundleFile,
          'tunnel',
          '--url',
          `http://127.0.0.1:${port1}`,
          '--url',
          `http://127.0.0.1:${port2}`,
          '--name',
          'mystack',
        ],
        {
          encoding: 'utf8',
          env: { ...process.env, HOME: fakeHome },
        }
      );
      const lines = tunnelOut
        .trim()
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      assert.equal(lines.length, 2);
      assert.match(lines[0], /^https:\/\/[a-z]+-[a-z]+-[a-z]+\.try\.domainku\.id$/);
      assert.match(lines[1], /^https:\/\/[a-z]+-[a-z]+-[a-z]+\.try\.domainku\.id$/);
      const slug1 = new URL(lines[0]).hostname.split('.')[0];
      const slug2 = new URL(lines[1]).hostname.split('.')[0];
      assert.notEqual(slug1, slug2);

      const { stdout: listOut } = await execFileAsync(process.execPath, [bundleFile, 'list'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: fakeHome },
      });
      assert.ok(listOut.includes('[aktif]'));
      const pidMatch = /PID\s+(\d+)\s+\(mystack\)/.exec(listOut);
      assert.ok(pidMatch, 'Expected daemon PID in list output');
      daemonPid = Number(pidMatch[1]);

      // Verify daemon ignores SIGINT & SIGHUP
      process.kill(daemonPid, 'SIGINT');
      process.kill(daemonPid, 'SIGHUP');
      await new Promise((r) => setTimeout(r, 250));

      const res1 = await fetch(`http://127.0.0.1:${edgePort}/t/${slug1}/`);
      assert.equal(await res1.text(), 'SERVICE_ONE_OK');
      const res2 = await fetch(`http://127.0.0.1:${edgePort}/t/${slug2}/`);
      assert.equal(await res2.text(), 'SERVICE_TWO_OK');

      const { stdout: logsOut } = await execFileAsync(
        process.execPath,
        [bundleFile, 'logs', 'mystack', '-n', '20'],
        {
          encoding: 'utf8',
          env: { ...process.env, HOME: fakeHome },
        }
      );
      assert.ok(logsOut.includes(`PID ${daemonPid} [mystack]`));

      const { stdout: stopOut } = await execFileAsync(
        process.execPath,
        [bundleFile, 'stop', 'mystack'],
        {
          encoding: 'utf8',
          env: { ...process.env, HOME: fakeHome },
        }
      );
      assert.ok(stopOut.includes('Tunnel dinonaktifkan'));
      assert.ok(stopOut.includes(`PID ${daemonPid}`));
      daemonPid = null;

      await new Promise((r) => setTimeout(r, 250));

      const { stdout: stoppedListOut } = await execFileAsync(process.execPath, [bundleFile, 'list'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: fakeHome },
      });
      assert.ok(stoppedListOut.includes('[nonaktif]'));

      // Reactivate stopped tunnel using `cmnty start`
      const { stdout: restartOut } = await execFileAsync(
        process.execPath,
        [bundleFile, 'start', 'mystack'],
        {
          encoding: 'utf8',
          env: { ...process.env, HOME: fakeHome },
        }
      );
      const restartLines = restartOut
        .trim()
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      assert.equal(restartLines.length, 2);
      assert.match(restartLines[0], /^https:\/\/[a-z]+-[a-z]+-[a-z]+\.try\.domainku\.id$/);
      assert.match(restartLines[1], /^https:\/\/[a-z]+-[a-z]+-[a-z]+\.try\.domainku\.id$/);
      const rSlug1 = new URL(restartLines[0]).hostname.split('.')[0];
      const rSlug2 = new URL(restartLines[1]).hostname.split('.')[0];
      assert.notEqual(rSlug1, rSlug2);

      const { stdout: activeAgainOut } = await execFileAsync(process.execPath, [bundleFile, 'list'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: fakeHome },
      });
      const activePidMatch = /PID\s+(\d+)\s+\(mystack\)\s+\[aktif\]/.exec(activeAgainOut);
      assert.ok(activePidMatch, 'Expected reactivated daemon PID in list output');
      daemonPid = Number(activePidMatch[1]);

      const rRes1 = await fetch(`http://127.0.0.1:${edgePort}/t/${rSlug1}/`);
      assert.equal(await rRes1.text(), 'SERVICE_ONE_OK');
      const rRes2 = await fetch(`http://127.0.0.1:${edgePort}/t/${rSlug2}/`);
      assert.equal(await rRes2.text(), 'SERVICE_TWO_OK');

      await execFileAsync(process.execPath, [bundleFile, 'stop', 'all'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: fakeHome },
      });
      daemonPid = null;
      await new Promise((r) => setTimeout(r, 250));

      const { stdout: removeOut } = await execFileAsync(
        process.execPath,
        [bundleFile, 'remove', 'all'],
        {
          encoding: 'utf8',
          env: { ...process.env, HOME: fakeHome },
        }
      );
      assert.ok(removeOut.includes('Berhasil menghapus 1 riwayat tunnel.'));
    } finally {
      if (daemonPid) {
        try {
          process.kill(daemonPid, 'SIGKILL');
        } catch {
          // Already exited
        }
      }
      fs.rmSync(fakeHome, { recursive: true, force: true });
      await closeServer(svcHttp1);
      await closeServer(svcHttp2);
    }
  } finally {
    await zeroConfigClient.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await closeServer(edgeHttp);
  }
});

test('TunnelRegistry prioritizes wildcard domain inferred from Host header when defaultDomain is unset', async () => {
  const edgeApp = express();
  const registry = new TunnelRegistry();
  edgeApp.use(createTunnelEdgeMiddleware({ registry, edgeHosts: ['cmnty.web.id', '127.0.0.1'] }));
  const edgeHttp = http.createServer(edgeApp);
  attachTunnelWebSocketUpgrade(edgeHttp, { registry, edgeHosts: ['cmnty.web.id', '127.0.0.1'] });
  const edgePort = await listenServer(edgeHttp);

  const localApp = express();
  localApp.get('/', (_req, res) => res.type('text/plain').send('WILDCARD_INFERRED_OK'));
  const localHttp = http.createServer(localApp);
  const localPort = await listenServer(localHttp);

  const wsUrl = `ws://127.0.0.1:${edgePort}/_tunnel/connect`;
  const clientWs = new WebSocket(wsUrl, {
    headers: { Host: 'cmnty.web.id', 'X-Forwarded-Proto': 'https' },
  });

  try {
    const regMsg = await new Promise<{
      type: string;
      slug: string;
      domain: string;
      url: string;
      fallbackUrl: string;
    }>((resolve, reject) => {
      clientWs.on('open', () => {
        clientWs.send(JSON.stringify({ type: 'tunnel:register' }));
      });
      clientWs.on('message', (data) => {
        resolve(JSON.parse(data.toString()));
      });
      clientWs.on('error', reject);
    });

    assert.equal(regMsg.type, 'tunnel:registered');
    assert.match(regMsg.slug, /^[a-z]+-[a-z]+-[a-z]+$/);
    assert.equal(regMsg.domain, 'cmnty.web.id');
    assert.equal(regMsg.url, `https://${regMsg.slug}.cmnty.web.id`);
    assert.equal(regMsg.fallbackUrl, `https://cmnty.web.id/t/${regMsg.slug}/`);
  } finally {
    void localPort;
    clientWs.close();
    await closeServer(localHttp);
    await closeServer(edgeHttp);
  }
});


