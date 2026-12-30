import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { AcmeCertificateManager } from './src/tunnel/acme.ts';
import { TunnelRegistry } from './src/tunnel/registry.ts';
import { attachTunnelWebSocketUpgrade, createTunnelEdgeMiddleware } from './src/tunnel/edgeServer.ts';
import { stripPort } from './src/tunnel/protocol.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const AUTO_HTTPS = process.env.AUTO_HTTPS === 'true' || process.argv.includes('--https');
const EDGE_ONLY = process.argv.includes('--edge');
const TUNNEL_DOMAIN = process.env.CMNTY_TUNNEL_DOMAIN || process.env.TUNNEL_DOMAIN || '';
const ACME_EMAIL = process.env.ACME_EMAIL || '';
const ACME_STAGING = process.env.ACME_STAGING === 'true';
const CLOUDFLARE_DNS_TOKEN = process.env.CLOUDFLARE_DNS_TOKEN || '';
const TUNNEL_AUTH_TOKEN = process.env.CMNTY_TUNNEL_AUTH_TOKEN || process.env.TUNNEL_AUTH_TOKEN || '';

async function startServer() {
  const app = express();
  const startedAt = Date.now();

  const certDir = path.resolve(process.cwd(), '.tunnel-certs');
  const acmeManager = new AcmeCertificateManager({
    certDir,
    email: ACME_EMAIL || undefined,
    staging: ACME_STAGING,
    cloudflareDnsToken: CLOUDFLARE_DNS_TOKEN || undefined,
    allowSelfSignedFallback: true,
  });

  const registry = new TunnelRegistry({
    defaultDomain: TUNNEL_DOMAIN || undefined,
    authToken: TUNNEL_AUTH_TOKEN || undefined,
    acmeManager,
  });

  const edgeHosts: string[] = ['localhost', '127.0.0.1'];
  if (TUNNEL_DOMAIN) {
    edgeHosts.push(TUNNEL_DOMAIN.toLowerCase());
  }
  if (process.env.APP_URL) {
    try {
      edgeHosts.push(stripPort(new URL(process.env.APP_URL).host));
    } catch {
      // Ignore invalid APP_URL
    }
  }

  app.use(
    createTunnelEdgeMiddleware({
      registry,
      acmeManager,
      edgeHosts,
      startedAt,
    })
  );

  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' || fs.existsSync(path.join(distDir, 'index.html'));

  const server = http.createServer(app);
  attachTunnelWebSocketUpgrade(server, {
    registry,
    acmeManager,
    edgeHosts,
    startedAt,
  });

  if (!EDGE_ONLY) {
    if (isProd && process.env.NODE_ENV === 'production') {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    }
  } else {
    app.get('/', (_req, res) => {
      res.status(200).type('application/json').send(
        JSON.stringify({
          service: 'Cmnty Tunnel Edge Gateway',
          status: 'ready',
          domain: TUNNEL_DOMAIN || null,
          activeTunnels: registry.listTunnels().length,
          connectEndpoint: '/_tunnel/connect',
        })
      );
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Cmnty Tunnel Edge] Listening on http://0.0.0.0:${PORT}`);
    if (TUNNEL_DOMAIN) {
      console.log(`[Cmnty Tunnel Edge] Custom Domain: *.${TUNNEL_DOMAIN}`);
    }
  });

  if (AUTO_HTTPS) {
    const httpPort = Number(process.env.ACME_HTTP_PORT || 80);
    const httpsPort = Number(process.env.HTTPS_PORT || 443);

    if (TUNNEL_DOMAIN) {
      void acmeManager
        .ensureCertificate(TUNNEL_DOMAIN, Boolean(CLOUDFLARE_DNS_TOKEN))
        .then(() => console.log(`[Cmnty Tunnel TLS] Certificate ready for ${TUNNEL_DOMAIN}`))
        .catch((err) => console.error('[Cmnty Tunnel TLS] Cert setup warning:', err));
    }

    const acmeRedirectApp = express();
    acmeRedirectApp.get('/.well-known/acme-challenge/:token', (req, res) => {
      const keyAuth = acmeManager.getHttp01ChallengeResponse(req.params.token);
      if (keyAuth) {
        res.status(200).type('text/plain').send(keyAuth);
        return;
      }
      res.status(404).send('Not found');
    });
    acmeRedirectApp.use((req, res) => {
      const host = stripPort(req.headers.host);
      res.redirect(301, `https://${host}${req.originalUrl}`);
    });

    const http80 = http.createServer(acmeRedirectApp);
    http80.listen(httpPort, '0.0.0.0', () => {
      console.log(`[Cmnty Tunnel ACME] HTTP-01 + HTTPS redirect listening on :${httpPort}`);
    });

    const httpsServer = https.createServer(
      {
        SNICallback: (servername, cb) => {
          acmeManager
            .getSecureContext(servername || TUNNEL_DOMAIN || 'localhost')
            .then((ctx) => cb(null, ctx))
            .catch((err) => cb(err as Error));
        },
      },
      app
    );

    attachTunnelWebSocketUpgrade(httpsServer, {
      registry,
      acmeManager,
      edgeHosts,
      startedAt,
    });

    httpsServer.listen(httpsPort, '0.0.0.0', () => {
      console.log(`[Cmnty Tunnel HTTPS] Auto-TLS SNI gateway listening on https://0.0.0.0:${httpsPort}`);
    });
  }
}

startServer().catch((err) => {
  console.error('[Cmnty Tunnel] Failed to start server:', err);
  process.exit(1);
});
