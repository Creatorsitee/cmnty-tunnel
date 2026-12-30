import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import express from 'express';
import { AcmeCertificateManager } from './acme.ts';
import { TunnelRegistry } from './registry.ts';
import { attachTunnelWebSocketUpgrade, createTunnelEdgeMiddleware } from './edgeServer.ts';
import { stripPort } from './protocol.ts';

export interface StandaloneEdgeOptions {
  port?: number;
  httpsPort?: number;
  acmeHttpPort?: number;
  autoHttps?: boolean;
  domain?: string;
  email?: string;
  staging?: boolean;
  cloudflareDnsToken?: string;
  authToken?: string;
  certDir?: string;
}

export async function startStandaloneEdgeServer(options: StandaloneEdgeOptions = {}) {
  const port = options.port ?? Number(process.env.PORT || 3000);
  const autoHttps = options.autoHttps ?? process.env.AUTO_HTTPS === 'true';
  const tunnelDomain = options.domain ?? process.env.CMNTY_TUNNEL_DOMAIN ?? process.env.TUNNEL_DOMAIN ?? '';
  const acmeEmail = options.email ?? process.env.ACME_EMAIL ?? '';
  const acmeStaging = options.staging ?? process.env.ACME_STAGING === 'true';
  const cloudflareDnsToken = options.cloudflareDnsToken ?? process.env.CLOUDFLARE_DNS_TOKEN ?? '';
  const authToken = options.authToken ?? process.env.CMNTY_TUNNEL_AUTH_TOKEN ?? process.env.TUNNEL_AUTH_TOKEN ?? '';
  const certDir = options.certDir ?? path.resolve(process.cwd(), '.tunnel-certs');
  const startedAt = Date.now();

  const acmeManager = new AcmeCertificateManager({
    certDir,
    email: acmeEmail || undefined,
    staging: acmeStaging,
    cloudflareDnsToken: cloudflareDnsToken || undefined,
    allowSelfSignedFallback: true,
  });

  const registry = new TunnelRegistry({
    defaultDomain: tunnelDomain || undefined,
    authToken: authToken || undefined,
    acmeManager,
  });

  const edgeHosts: string[] = ['localhost', '127.0.0.1'];
  if (tunnelDomain) {
    edgeHosts.push(tunnelDomain.toLowerCase());
  }

  const app = express();
  app.use(
    createTunnelEdgeMiddleware({
      registry,
      acmeManager,
      edgeHosts,
      startedAt,
    })
  );

  app.get('/', (_req, res) => {
    res.status(200).json({
      service: 'Cmnty Tunnel Edge Gateway',
      status: 'ready',
      domain: tunnelDomain || null,
      activeTunnels: registry.listTunnels().length,
      connectEndpoint: '/_tunnel/connect',
    });
  });

  const server = http.createServer(app);
  attachTunnelWebSocketUpgrade(server, {
    registry,
    acmeManager,
    edgeHosts,
    startedAt,
  });

  await new Promise<void>((resolve) => {
    server.listen(port, '0.0.0.0', () => {
      console.log(`[Cmnty Tunnel Edge] Listening on http://0.0.0.0:${port}`);
      if (tunnelDomain) {
        console.log(`[Cmnty Tunnel Edge] Custom Domain: *.${tunnelDomain}`);
      }
      resolve();
    });
  });

  if (autoHttps) {
    const httpPort = options.acmeHttpPort ?? Number(process.env.ACME_HTTP_PORT || 80);
    const httpsPort = options.httpsPort ?? Number(process.env.HTTPS_PORT || 443);

    if (tunnelDomain) {
      void acmeManager
        .ensureCertificate(tunnelDomain, Boolean(cloudflareDnsToken))
        .then(() => console.log(`[Cmnty Tunnel TLS] Certificate ready for ${tunnelDomain}`))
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
            .getSecureContext(servername || tunnelDomain || 'localhost')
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

  return { server, registry, acmeManager };
}
