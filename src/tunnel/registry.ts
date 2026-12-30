import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WebSocket } from 'ws';
import {
  decodeMessage,
  encodeMessage,
  generateSlug,
  sanitizeDomain,
  sanitizeHeadersForProxy,
  sanitizeSubdomain,
  stripPort,
  type TunnelMessage,
} from './protocol.ts';
import type { AcmeCertificateManager } from './acme.ts';

export interface ActiveTunnelInfo {
  tunnelId: string;
  slug: string;
  domain: string;
  url: string;
  fallbackUrl: string;
  createdAt: number;
  lastHeartbeatAt: number;
  latencyMs: number | null;
  requestsHandled: number;
}

interface PendingHttpStream {
  res: ServerResponse;
  timeout: NodeJS.Timeout;
  headersSent: boolean;
  ended: boolean;
  mode: 'subdomain' | 'path';
}

interface PendingWsStream {
  visitorWs: WebSocket;
  opened: boolean;
  queuedFrames: Array<{ dataBase64: string; isBinary: boolean }>;
}

interface TunnelSession {
  tunnelId: string;
  slug: string;
  domain: string;
  url: string;
  fallbackUrl: string;
  ws: WebSocket;
  createdAt: number;
  lastHeartbeatAt: number;
  latencyMs: number | null;
  requestsHandled: number;
  httpStreams: Map<string, PendingHttpStream>;
  wsStreams: Map<string, PendingWsStream>;
  heartbeatTimer: NodeJS.Timeout;
}

export interface TunnelRegistryOptions {
  defaultDomain?: string;
  authToken?: string;
  requestTimeoutMs?: number;
  acmeManager?: AcmeCertificateManager;
}

export class TunnelRegistry {
  private readonly tunnelsBySlug = new Map<string, TunnelSession>();
  private readonly slugDomains = new Map<string, string>();
  private readonly defaultDomain: string;
  private readonly authToken?: string;
  private readonly requestTimeoutMs: number;
  private readonly acmeManager?: AcmeCertificateManager;

  constructor(options: TunnelRegistryOptions = {}) {
    this.defaultDomain = sanitizeDomain(options.defaultDomain || '') || 'localhost';
    this.authToken = options.authToken?.trim() || undefined;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 45_000;
    this.acmeManager = options.acmeManager;
  }

  getActiveSlugs(): Set<string> {
    return new Set(this.tunnelsBySlug.keys());
  }

  getSlugDomains(): Map<string, string> {
    return new Map(this.slugDomains);
  }

  listTunnels(): ActiveTunnelInfo[] {
    return Array.from(this.tunnelsBySlug.values()).map((t) => ({
      tunnelId: t.tunnelId,
      slug: t.slug,
      domain: t.domain,
      url: t.url,
      fallbackUrl: t.fallbackUrl,
      createdAt: t.createdAt,
      lastHeartbeatAt: t.lastHeartbeatAt,
      latencyMs: t.latencyMs,
      requestsHandled: t.requestsHandled,
    }));
  }

  hasTunnel(slug: string): boolean {
    return this.tunnelsBySlug.has(slug.toLowerCase());
  }

  handleAgentConnection(ws: WebSocket, req: IncomingMessage): void {
    let session: TunnelSession | null = null;
    const registerTimeout = setTimeout(() => {
      if (!session && ws.readyState === ws.OPEN) {
        ws.send(
          encodeMessage({
            type: 'tunnel:error',
            code: 'REGISTER_TIMEOUT',
            message: 'Timed out waiting for tunnel:register handshake.',
          })
        );
        ws.close(4001, 'Registration timeout');
      }
    }, 10_000);

    ws.on('message', (raw) => {
      const msg = decodeMessage(raw as Buffer | string);
      if (!msg) return;

      if (msg.type === 'tunnel:register') {
        clearTimeout(registerTimeout);
        if (session) return;

        if (this.authToken && msg.token !== this.authToken) {
          ws.send(
            encodeMessage({
              type: 'tunnel:error',
              code: 'UNAUTHORIZED',
              message: 'Invalid or missing tunnel authentication token.',
            })
          );
          ws.close(4003, 'Unauthorized');
          return;
        }

        const requestedSubdomain = msg.subdomain ? sanitizeSubdomain(msg.subdomain) : null;
        if (msg.subdomain && !requestedSubdomain) {
          ws.send(
            encodeMessage({
              type: 'tunnel:error',
              code: 'INVALID_SUBDOMAIN',
              message: 'Subdomain must be 2-63 lowercase alphanumeric characters or hyphens.',
            })
          );
          ws.close(4002, 'Invalid subdomain');
          return;
        }

        if (requestedSubdomain && this.tunnelsBySlug.has(requestedSubdomain)) {
          ws.send(
            encodeMessage({
              type: 'tunnel:error',
              code: 'SUBDOMAIN_IN_USE',
              message: `Subdomain "${requestedSubdomain}" is currently active.`,
            })
          );
          ws.close(4009, 'Subdomain already in use');
          return;
        }

        const slug = requestedSubdomain || generateSlug(this.tunnelsBySlug as unknown as ReadonlySet<string>);
        const edgeHostHeader = req.headers.host || 'localhost:3000';
        const edgeHostname = stripPort(edgeHostHeader) || 'localhost';
        const requestedDomain = msg.domain ? sanitizeDomain(msg.domain) : null;
        const configuredDefaultDomain = this.defaultDomain !== 'localhost' ? this.defaultDomain : null;
        const effectiveCustomDomain = requestedDomain || configuredDefaultDomain;
        const domain = effectiveCustomDomain || edgeHostname;

        const isHttpsEdge =
          req.headers['x-forwarded-proto'] === 'https' ||
          Boolean((req.socket as { encrypted?: boolean }).encrypted) ||
          Boolean(effectiveCustomDomain);

        const scheme = isHttpsEdge ? 'https' : 'http';
        const fallbackUrl = `${isHttpsEdge ? 'https' : 'http'}://${edgeHostHeader}/t/${slug}/`;
        const url = effectiveCustomDomain
          ? `${scheme}://${slug}.${effectiveCustomDomain}`
          : fallbackUrl;
        const tunnelId = crypto.randomUUID();

        const heartbeatTimer = setInterval(() => {
          if (ws.readyState === ws.OPEN) {
            ws.send(encodeMessage({ type: 'ping', ts: Date.now() }));
          }
        }, 15_000);

        session = {
          tunnelId,
          slug,
          domain,
          url,
          fallbackUrl,
          ws,
          createdAt: Date.now(),
          lastHeartbeatAt: Date.now(),
          latencyMs: null,
          requestsHandled: 0,
          httpStreams: new Map(),
          wsStreams: new Map(),
          heartbeatTimer,
        };

        this.tunnelsBySlug.set(slug, session);
        if (effectiveCustomDomain) {
          this.slugDomains.set(slug, effectiveCustomDomain);
        }

        if (this.acmeManager && effectiveCustomDomain) {
          void this.acmeManager.ensureCertificate(`${slug}.${effectiveCustomDomain}`, false).catch(() => undefined);
        }

        ws.send(
          encodeMessage({
            type: 'tunnel:registered',
            tunnelId,
            slug,
            domain,
            url,
            fallbackUrl,
            edgeHost: edgeHostHeader,
            httpsEnabled: isHttpsEdge,
          })
        );
        return;
      }

      if (!session) return;
      this.handleAgentMessage(session, msg);
    });

    const cleanup = () => {
      clearTimeout(registerTimeout);
      if (!session) return;
      clearInterval(session.heartbeatTimer);
      this.tunnelsBySlug.delete(session.slug);
      this.slugDomains.delete(session.slug);

      for (const stream of session.httpStreams.values()) {
        clearTimeout(stream.timeout);
        if (!stream.ended && !stream.res.writableEnded) {
          if (!stream.headersSent) {
            stream.res.statusCode = 502;
            stream.res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          }
          stream.res.end('502 Bad Gateway: Cmnty Tunnel agent disconnected.');
        }
      }
      session.httpStreams.clear();

      for (const wsStream of session.wsStreams.values()) {
        if (wsStream.visitorWs.readyState === wsStream.visitorWs.OPEN) {
          wsStream.visitorWs.close(1014, 'Tunnel agent disconnected');
        }
      }
      session.wsStreams.clear();
      session = null;
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  }

  private handleAgentMessage(session: TunnelSession, msg: TunnelMessage): void {
    switch (msg.type) {
      case 'pong': {
        session.lastHeartbeatAt = Date.now();
        session.latencyMs = Math.max(0, Date.now() - msg.ts);
        break;
      }
      case 'http:response_head': {
        const stream = session.httpStreams.get(msg.streamId);
        if (!stream || stream.ended) return;
        stream.headersSent = true;
        stream.res.statusCode = msg.statusCode;
        if (msg.statusMessage) {
          stream.res.statusMessage = msg.statusMessage;
        }
        const safeHeaders = sanitizeHeadersForProxy(msg.headers, { preserveHost: true });
        if (stream.mode === 'path' && typeof safeHeaders.location === 'string') {
          const loc = safeHeaders.location;
          if (loc.startsWith('/') && !loc.startsWith('//') && !loc.startsWith(`/t/${session.slug}/`) && loc !== `/t/${session.slug}`) {
            safeHeaders.location = `/t/${session.slug}${loc}`;
          }
        }
        for (const [k, v] of Object.entries(safeHeaders)) {
          try {
            stream.res.setHeader(k, v);
          } catch {
            // Ignore invalid header values
          }
        }
        if (stream.mode === 'path') {
          const ct = typeof safeHeaders['content-type'] === 'string' ? safeHeaders['content-type'] : '';
          if (ct.includes('text/html')) {
            const existingCookies = stream.res.getHeader('set-cookie');
            const cmntyCookie = `__cmnty_slug=${session.slug}; Path=/; SameSite=Lax`;
            if (Array.isArray(existingCookies)) {
              stream.res.setHeader('set-cookie', [...existingCookies, cmntyCookie]);
            } else if (typeof existingCookies === 'string') {
              stream.res.setHeader('set-cookie', [existingCookies, cmntyCookie]);
            } else {
              stream.res.setHeader('set-cookie', cmntyCookie);
            }
          }
        }
        stream.res.setHeader('x-powered-by-tunnel', 'CmntyTunnel');
        break;
      }
      case 'http:response_body': {
        const stream = session.httpStreams.get(msg.streamId);
        if (!stream || stream.ended) return;
        const buf = Buffer.from(msg.chunkBase64, 'base64');
        if (!stream.res.writableEnded) {
          stream.res.write(buf);
        }
        break;
      }
      case 'http:response_end': {
        const stream = session.httpStreams.get(msg.streamId);
        if (!stream) return;
        clearTimeout(stream.timeout);
        stream.ended = true;
        session.httpStreams.delete(msg.streamId);
        if (!stream.res.writableEnded) {
          stream.res.end();
        }
        break;
      }
      case 'http:error': {
        const stream = session.httpStreams.get(msg.streamId);
        if (!stream) return;
        clearTimeout(stream.timeout);
        stream.ended = true;
        session.httpStreams.delete(msg.streamId);
        if (!stream.res.writableEnded) {
          if (!stream.headersSent) {
            stream.res.statusCode = msg.statusCode || 502;
            stream.res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          }
          stream.res.end(msg.message || '502 Bad Gateway');
        }
        break;
      }
      case 'ws:opened': {
        const wsStream = session.wsStreams.get(msg.streamId);
        if (!wsStream) return;
        wsStream.opened = true;
        for (const queued of wsStream.queuedFrames) {
          session.ws.send(
            encodeMessage({
              type: 'ws:frame',
              streamId: msg.streamId,
              dataBase64: queued.dataBase64,
              isBinary: queued.isBinary,
            })
          );
        }
        wsStream.queuedFrames = [];
        break;
      }
      case 'ws:frame': {
        const wsStream = session.wsStreams.get(msg.streamId);
        if (!wsStream) return;
        if (wsStream.visitorWs.readyState === wsStream.visitorWs.OPEN) {
          const payload = Buffer.from(msg.dataBase64, 'base64');
          wsStream.visitorWs.send(msg.isBinary ? payload : payload.toString('utf8'));
        }
        break;
      }
      case 'ws:close': {
        const wsStream = session.wsStreams.get(msg.streamId);
        if (!wsStream) return;
        session.wsStreams.delete(msg.streamId);
        if (wsStream.visitorWs.readyState === wsStream.visitorWs.OPEN) {
          wsStream.visitorWs.close(msg.code || 1000, msg.reason || '');
        }
        break;
      }
      default:
        break;
    }
  }

  forwardHttpRequest(
    slug: string,
    req: IncomingMessage,
    res: ServerResponse,
    rewritePath: string,
    mode: 'subdomain' | 'path' = 'subdomain'
  ): boolean {
    const session = this.tunnelsBySlug.get(slug.toLowerCase());
    if (!session || session.ws.readyState !== session.ws.OPEN) {
      return false;
    }

    const streamId = crypto.randomUUID();
    session.requestsHandled += 1;

    const timeout = setTimeout(() => {
      const pending = session.httpStreams.get(streamId);
      if (!pending || pending.ended) return;
      pending.ended = true;
      session.httpStreams.delete(streamId);
      if (!res.writableEnded) {
        if (!pending.headersSent) {
          res.statusCode = 504;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        }
        res.end('504 Gateway Timeout: Local origin did not respond in time.');
      }
    }, this.requestTimeoutMs);

    session.httpStreams.set(streamId, {
      res,
      timeout,
      headersSent: false,
      ended: false,
      mode,
    });

    const headers = sanitizeHeadersForProxy(req.headers, { preserveHost: true });
    const remoteIp = req.socket.remoteAddress || '';
    const existingXff = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
    headers['x-forwarded-for'] = existingXff ? `${existingXff}, ${remoteIp}` : remoteIp;
    headers['x-forwarded-proto'] =
      (typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'] : '') ||
      ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http');
    if (req.headers.host) {
      headers['x-forwarded-host'] = req.headers.host;
    }
    headers['x-tunnel-slug'] = session.slug;

    const method = req.method || 'GET';
    const hasBody = method !== 'GET' && method !== 'HEAD';

    session.ws.send(
      encodeMessage({
        type: 'http:request',
        streamId,
        method,
        path: rewritePath || '/',
        headers,
        hasBody,
      })
    );

    if (!hasBody) {
      session.ws.send(encodeMessage({ type: 'http:request_end', streamId }));
    } else {
      req.on('data', (chunk: Buffer) => {
        if (session.ws.readyState === session.ws.OPEN) {
          session.ws.send(
            encodeMessage({
              type: 'http:request_body',
              streamId,
              chunkBase64: chunk.toString('base64'),
            })
          );
        }
      });
      req.on('end', () => {
        if (session.ws.readyState === session.ws.OPEN) {
          session.ws.send(encodeMessage({ type: 'http:request_end', streamId }));
        }
      });
      req.on('error', () => {
        if (session.ws.readyState === session.ws.OPEN) {
          session.ws.send(encodeMessage({ type: 'http:request_end', streamId }));
        }
      });
    }

    res.on('close', () => {
      const pending = session.httpStreams.get(streamId);
      if (pending && !pending.ended) {
        clearTimeout(pending.timeout);
        pending.ended = true;
        session.httpStreams.delete(streamId);
      }
    });

    return true;
  }

  forwardWebSocket(
    slug: string,
    visitorWs: WebSocket,
    req: IncomingMessage,
    rewritePath: string
  ): boolean {
    const session = this.tunnelsBySlug.get(slug.toLowerCase());
    if (!session || session.ws.readyState !== session.ws.OPEN) {
      return false;
    }

    const streamId = crypto.randomUUID();
    const stream: PendingWsStream = {
      visitorWs,
      opened: false,
      queuedFrames: [],
    };
    session.wsStreams.set(streamId, stream);

    const protocolHeader = req.headers['sec-websocket-protocol'];
    const protocols = typeof protocolHeader === 'string'
      ? protocolHeader.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;

    session.ws.send(
      encodeMessage({
        type: 'ws:open',
        streamId,
        path: rewritePath || '/',
        headers: sanitizeHeadersForProxy(req.headers, { preserveHost: true }),
        protocols,
      })
    );

    visitorWs.on('message', (data, isBinary) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      const dataBase64 = buf.toString('base64');
      if (!stream.opened) {
        stream.queuedFrames.push({ dataBase64, isBinary });
        return;
      }
      if (session.ws.readyState === session.ws.OPEN) {
        session.ws.send(
          encodeMessage({
            type: 'ws:frame',
            streamId,
            dataBase64,
            isBinary,
          })
        );
      }
    });

    visitorWs.on('close', (code, reason) => {
      session.wsStreams.delete(streamId);
      if (session.ws.readyState === session.ws.OPEN) {
        session.ws.send(
          encodeMessage({
            type: 'ws:close',
            streamId,
            code,
            reason: reason.toString('utf8'),
          })
        );
      }
    });

    visitorWs.on('error', () => {
      session.wsStreams.delete(streamId);
    });

    return true;
  }
}
