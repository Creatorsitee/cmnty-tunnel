import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Server as HttpsServer } from 'node:https';
import type { Socket } from 'node:net';
import type { Request, Response, NextFunction } from 'express';
import { WebSocketServer } from 'ws';
import { resolveTunnelTarget, stripPort } from './protocol.ts';
import type { TunnelRegistry } from './registry.ts';
import type { AcmeCertificateManager } from './acme.ts';
import { buildInstallScript, getStandaloneCliBundle } from './bundleCli.ts';

export interface EdgeServerOptions {
  registry: TunnelRegistry;
  acmeManager?: AcmeCertificateManager;
  edgeHosts?: string[];
  startedAt?: number;
}

export function createTunnelEdgeMiddleware(options: EdgeServerOptions) {
  const { registry, acmeManager } = options;
  const edgeHosts = new Set((options.edgeHosts || []).map((h) => h.toLowerCase()));
  const startedAt = options.startedAt ?? Date.now();

  return (req: Request, res: Response, next: NextFunction) => {
    const urlPath = req.originalUrl || req.url || '/';

    if (acmeManager && urlPath.startsWith('/.well-known/acme-challenge/')) {
      const token = urlPath.slice('/.well-known/acme-challenge/'.length).split('?')[0];
      const keyAuth = acmeManager.getHttp01ChallengeResponse(token);
      if (keyAuth) {
        res.status(200).type('text/plain').send(keyAuth);
        return;
      }
    }

    if (
      urlPath.startsWith('/.tunnel-certs') ||
      (process.env.NODE_ENV === 'production' &&
        (urlPath.startsWith('/src/') || urlPath.startsWith('/cli/') || urlPath === '/server.ts'))
    ) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }

    if (urlPath === '/_tunnel/health' || urlPath.startsWith('/_tunnel/health?')) {
      res.json({
        ok: true,
        service: 'cmntytunnel-edge',
        activeTunnels: registry.listTunnels().length,
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      });
      return;
    }

    if (urlPath === '/_tunnel/status' || urlPath.startsWith('/_tunnel/status?')) {
      const adminSecret = process.env.CMNTY_TUNNEL_AUTH_TOKEN || process.env.TUNNEL_AUTH_TOKEN;
      const authHeader = req.headers.authorization;
      const isAuthorized =
        Boolean(adminSecret) && authHeader === `Bearer ${adminSecret}`;

      const tunnels = registry.listTunnels();
      if (!isAuthorized) {
        res.json({
          ok: true,
          activeCount: tunnels.length,
        });
        return;
      }

      res.json({
        ok: true,
        activeCount: tunnels.length,
        tunnels: tunnels.map((t) => ({
          slug: t.slug,
          domain: t.domain,
          url: t.url,
          fallbackUrl: t.fallbackUrl,
          latencyMs: t.latencyMs,
          requestsHandled: t.requestsHandled,
          connectedSince: new Date(t.createdAt).toISOString(),
        })),
      });
      return;
    }

    if (
      urlPath === '/_tunnel/cmntytunnel.cjs' ||
      urlPath.startsWith('/_tunnel/cmntytunnel.cjs?')
    ) {
      const protoHeader = typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim()
        : (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
      const hostHeader = req.headers.host || '127.0.0.1:3000';
      const wsScheme = protoHeader === 'https' ? 'wss' : 'ws';
      const defaultWsUrl = `${wsScheme}://${hostHeader}/_tunnel/connect`;

      void getStandaloneCliBundle(defaultWsUrl)
        .then((bundle) => {
          res.status(200).type('application/javascript; charset=utf-8').send(bundle);
        })
        .catch(() => {
          res.status(500).type('text/plain').send('CLI bundle unavailable.');
        });
      return;
    }

    if (urlPath === '/_tunnel/install.sh' || urlPath.startsWith('/_tunnel/install.sh?')) {
      const protoHeader = typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim()
        : (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
      const hostHeader = req.headers.host || '127.0.0.1:3000';
      const baseHttpUrl = `${protoHeader}://${hostHeader}`;
      const wsScheme = protoHeader === 'https' ? 'wss' : 'ws';
      const defaultWsUrl = `${wsScheme}://${hostHeader}/_tunnel/connect`;
      res.status(200).type('text/x-shellscript; charset=utf-8').send(buildInstallScript(baseHttpUrl, defaultWsUrl));
      return;
    }

    const accept = typeof req.headers.accept === 'string' ? req.headers.accept : '';
    const secFetchDest =
      typeof req.headers['sec-fetch-dest'] === 'string' ? req.headers['sec-fetch-dest'] : '';
    const secFetchMode =
      typeof req.headers['sec-fetch-mode'] === 'string' ? req.headers['sec-fetch-mode'] : '';
    const isGetOrHead = req.method === 'GET' || req.method === 'HEAD';
    const isDocumentNavigation =
      isGetOrHead &&
      (secFetchDest === 'document' ||
        secFetchMode === 'navigate' ||
        (accept.includes('text/html') && !secFetchDest));

    const resolution = resolveTunnelTarget({
      hostHeader: req.headers.host,
      urlPath,
      activeSlugs: registry.getActiveSlugs(),
      slugDomains: registry.getSlugDomains(),
      edgeHosts,
      refererHeader: req.headers.referer,
      cookieHeader: req.headers.cookie,
      isDocumentNavigation,
    });

    if (resolution) {
      if (
        resolution.needsTrailingSlashRedirect &&
        isGetOrHead &&
        registry.hasTunnel(resolution.slug)
      ) {
        const qIdx = urlPath.indexOf('?');
        const qs = qIdx >= 0 ? urlPath.slice(qIdx) : '';
        res.redirect(302, `/t/${resolution.slug}/${qs}`);
        return;
      }

      if (
        resolution.needsPathPrefixRedirect &&
        isGetOrHead &&
        registry.hasTunnel(resolution.slug)
      ) {
        const targetPath = resolution.rewritePath.startsWith('/')
          ? resolution.rewritePath
          : `/${resolution.rewritePath}`;
        res.redirect(302, `/t/${resolution.slug}${targetPath}`);
        return;
      }

      const ok = registry.forwardHttpRequest(
        resolution.slug,
        req,
        res,
        resolution.rewritePath,
        resolution.mode
      );
      if (!ok) {
        res.status(404).type('text/plain; charset=utf-8').send(
          `Cmnty Tunnel Error 1033: Tunnel "${resolution.slug}" is offline or does not exist.`
        );
      }
      return;
    }

    next();
  };
}

export function attachTunnelWebSocketUpgrade(
  server: HttpServer | HttpsServer,
  options: EdgeServerOptions
): WebSocketServer {
  const { registry } = options;
  const edgeHosts = new Set((options.edgeHosts || []).map((h) => h.toLowerCase()));
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const rawUrl = req.url || '/';
    const pathname = rawUrl.split('?')[0];

    if (pathname === '/_tunnel/connect' || pathname === '/ws/tunnel') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        registry.handleAgentConnection(ws, req);
      });
      return;
    }

    const hostOnly = stripPort(req.headers.host);
    const resolution = resolveTunnelTarget({
      hostHeader: hostOnly,
      urlPath: rawUrl,
      activeSlugs: registry.getActiveSlugs(),
      slugDomains: registry.getSlugDomains(),
      edgeHosts,
      refererHeader: req.headers.referer,
      cookieHeader: req.headers.cookie,
      isWebSocketUpgrade: true,
    });

    if (resolution && registry.hasTunnel(resolution.slug)) {
      wss.handleUpgrade(req, socket, head, (visitorWs) => {
        const ok = registry.forwardWebSocket(
          resolution.slug,
          visitorWs,
          req,
          resolution.rewritePath
        );
        if (!ok) {
          visitorWs.close(1014, 'Tunnel unavailable');
        }
      });
      return;
    }

    // Do not destroy Vite or unrelated upgrade sockets unless it's clearly a missing tunnel
    if (pathname.startsWith('/t/')) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
    }
  });

  return wss;
}
