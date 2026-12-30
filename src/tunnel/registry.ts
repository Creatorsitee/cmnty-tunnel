import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WebSocket } from 'ws';
import {
  decodeMessage,
  encodeMessage,
  generateSlug,
  rewriteHtmlForPathTunnel,
  rewriteLocationForPathTunnel,
  sanitizeDomain,
  sanitizeHeadersForProxy,
  stripPort,
  type HeaderMap,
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

const MAX_HTML_REWRITE_BYTES = 4 * 1024 * 1024;

interface PendingHttpStream {
  res: ServerResponse;
  timeout: NodeJS.Timeout;
  headersSent: boolean;
  ended: boolean;
  mode: 'subdomain' | 'path';
  edgeHostHeader?: string;
  isHeadMethod?: boolean;
  pendingStatusCode?: number;
  pendingStatusMessage?: string;
  pendingHeaders?: HeaderMap;
  isHtmlRewriteMode?: boolean;
  htmlChunks?: Buffer[];
  htmlBytes?: number;
  contentEncoding?: string;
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

        const slug = generateSlug(this.tunnelsBySlug as unknown as ReadonlySet<string>);
        const edgeHostHeader = req.headers.host || 'localhost:3000';
        const edgeHostname = stripPort(edgeHostHeader) || 'localhost';
        const requestedDomain = msg.domain ? sanitizeDomain(msg.domain) : null;
        const configuredDefaultDomain = this.defaultDomain !== 'localhost' ? this.defaultDomain : null;
        const isIpv4Host = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(edgeHostname);
        const allowInferredWildcard = process.env.CMNTY_PATH_MODE_ONLY !== 'true' && !isIpv4Host;
        const inferredWildcardDomain = allowInferredWildcard ? sanitizeDomain(edgeHostname) : null;
        const effectiveCustomDomain =
          requestedDomain || configuredDefaultDomain || inferredWildcardDomain;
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

        const safeHeaders = sanitizeHeadersForProxy(msg.headers, { preserveHost: true });
        if (stream.mode === 'path' && typeof safeHeaders.location === 'string') {
          safeHeaders.location = rewriteLocationForPathTunnel(
            safeHeaders.location,
            session.slug,
            stream.edgeHostHeader
          );
        }

        const ct = typeof safeHeaders['content-type'] === 'string' ? safeHeaders['content-type'].toLowerCase() : '';
        const shouldSetSlugCookie =
          stream.mode === 'path' &&
          (ct.includes('text/html') || typeof safeHeaders.location === 'string');

        if (shouldSetSlugCookie) {
          const cmntyCookie = `__cmnty_slug=${session.slug}; Path=/; SameSite=Lax`;
          const existingCookies = safeHeaders['set-cookie'];
          if (Array.isArray(existingCookies)) {
            safeHeaders['set-cookie'] = [...existingCookies, cmntyCookie];
          } else if (typeof existingCookies === 'string') {
            safeHeaders['set-cookie'] = [existingCookies, cmntyCookie];
          } else {
            safeHeaders['set-cookie'] = cmntyCookie;
          }
        }

        const shouldBufferHtml =
          stream.mode === 'path' &&
          !stream.isHeadMethod &&
          ct.includes('text/html');

        if (shouldBufferHtml) {
          stream.pendingStatusCode = msg.statusCode;
          stream.pendingStatusMessage = msg.statusMessage;
          stream.pendingHeaders = safeHeaders;
          stream.isHtmlRewriteMode = true;
          stream.htmlChunks = [];
          stream.htmlBytes = 0;
          stream.contentEncoding =
            typeof safeHeaders['content-encoding'] === 'string'
              ? safeHeaders['content-encoding'].split(',')[0].trim().toLowerCase()
              : '';
          return;
        }

        this.writeResponseHead(stream, msg.statusCode, msg.statusMessage, safeHeaders);
        break;
      }
      case 'http:response_body': {
        const stream = session.httpStreams.get(msg.streamId);
        if (!stream || stream.ended) return;
        const buf = Buffer.from(msg.chunkBase64, 'base64');

        if (stream.isHtmlRewriteMode && stream.htmlChunks) {
          const nextBytes = (stream.htmlBytes || 0) + buf.length;
          if (nextBytes <= MAX_HTML_REWRITE_BYTES) {
            stream.htmlChunks.push(buf);
            stream.htmlBytes = nextBytes;
            return;
          }
          // Exceeded cap: flush headers and accumulated chunks as raw stream
          stream.isHtmlRewriteMode = false;
          this.writeResponseHead(
            stream,
            stream.pendingStatusCode || 200,
            stream.pendingStatusMessage,
            stream.pendingHeaders || {}
          );
          if (!stream.res.writableEnded) {
            for (const c of stream.htmlChunks) {
              stream.res.write(c);
            }
            stream.res.write(buf);
          }
          stream.htmlChunks = undefined;
          return;
        }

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

        if (stream.isHtmlRewriteMode && stream.pendingHeaders) {
          const rawBuf = Buffer.concat(stream.htmlChunks || []);
          const headers = { ...stream.pendingHeaders };
          const decoded = this.decodeBodyIfCompressed(rawBuf, stream.contentEncoding || '');
          let outBuf = rawBuf;

          if (decoded !== null) {
            const rewritten = rewriteHtmlForPathTunnel(decoded.toString('utf8'), session.slug);
            outBuf = Buffer.from(rewritten, 'utf8');
            delete headers['content-encoding'];
            delete headers['content-length'];
            headers['content-length'] = String(outBuf.length);
          }

          this.writeResponseHead(
            stream,
            stream.pendingStatusCode || 200,
            stream.pendingStatusMessage,
            headers
          );
          if (!stream.res.writableEnded) {
            stream.res.end(outBuf);
          }
          return;
        }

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

    const method = req.method || 'GET';
    const hasBody = method !== 'GET' && method !== 'HEAD';

    session.httpStreams.set(streamId, {
      res,
      timeout,
      headersSent: false,
      ended: false,
      mode,
      edgeHostHeader: req.headers.host,
      isHeadMethod: method === 'HEAD',
    });

    const headers = sanitizeHeadersForProxy(req.headers, { preserveHost: true });
    if (mode === 'path') {
      headers['accept-encoding'] = 'identity';
    }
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

  private writeResponseHead(
    stream: PendingHttpStream,
    statusCode: number,
    statusMessage: string | undefined,
    headers: HeaderMap
  ): void {
    if (stream.headersSent) return;
    stream.headersSent = true;
    stream.res.statusCode = statusCode;
    if (statusMessage) {
      stream.res.statusMessage = statusMessage;
    }
    for (const [k, v] of Object.entries(headers)) {
      try {
        stream.res.setHeader(k, v);
      } catch {
        // Ignore invalid header values
      }
    }
    stream.res.setHeader('x-powered-by-tunnel', 'CmntyTunnel');
  }

  private decodeBodyIfCompressed(raw: Buffer, encoding: string): Buffer | null {
    try {
      if (!encoding || encoding === 'identity') {
        return raw;
      }
      if (encoding === 'gzip' || encoding === 'x-gzip') {
        return zlib.gunzipSync(raw);
      }
      if (encoding === 'deflate') {
        return zlib.inflateSync(raw);
      }
      if (encoding === 'br') {
        return zlib.brotliDecompressSync(raw);
      }
      return null;
    } catch {
      return null;
    }
  }
}
