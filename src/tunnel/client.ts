import http from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import {
  decodeMessage,
  encodeMessage,
  normalizeLocalOrigin,
  sanitizeHeadersForProxy,
  type TunnelMessage,
} from './protocol.ts';

export interface CmntyTunnelClientOptions {
  localUrl: string;
  edgeUrl: string;
  domain?: string;
  subdomain?: string;
  token?: string;
  rejectUnauthorizedLocal?: boolean;
  reconnect?: boolean;
}

export interface TunnelRegisteredInfo {
  tunnelId: string;
  slug: string;
  domain: string;
  url: string;
  fallbackUrl: string;
  edgeHost: string;
  httpsEnabled: boolean;
}

export interface TunnelAccessLog {
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
}

export class CmntyTunnelClient extends EventEmitter {
  private readonly localOrigin: string;
  private readonly edgeUrl: string;
  private readonly domain?: string;
  private readonly subdomain?: string;
  private readonly token?: string;
  private readonly rejectUnauthorizedLocal: boolean;
  private readonly reconnect: boolean;

  private ws: WebSocket | null = null;
  private closedByUser = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly localStreams = new Map<string, http.ClientRequest>();
  private readonly localWsMap = new Map<string, WebSocket>();
  public currentInfo: TunnelRegisteredInfo | null = null;

  constructor(options: CmntyTunnelClientOptions) {
    super();
    this.localOrigin = normalizeLocalOrigin(options.localUrl);
    this.edgeUrl = options.edgeUrl;
    this.domain = options.domain;
    this.subdomain = options.subdomain;
    this.token = options.token;
    this.rejectUnauthorizedLocal = options.rejectUnauthorizedLocal ?? true;
    this.reconnect = options.reconnect ?? true;
  }

  async connect(): Promise<TunnelRegisteredInfo> {
    this.closedByUser = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.edgeUrl);
      this.ws = ws;

      ws.on('open', () => {
        this.reconnectAttempts = 0;
        ws.send(
          encodeMessage({
            type: 'tunnel:register',
            domain: this.domain,
            subdomain: this.subdomain,
            token: this.token,
            localUrl: this.localOrigin,
          })
        );
      });

      ws.on('message', (raw) => {
        const msg = decodeMessage(raw as Buffer | string);
        if (!msg) return;

        if (msg.type === 'tunnel:registered') {
          this.currentInfo = {
            tunnelId: msg.tunnelId,
            slug: msg.slug,
            domain: msg.domain,
            url: msg.url,
            fallbackUrl: msg.fallbackUrl,
            edgeHost: msg.edgeHost,
            httpsEnabled: msg.httpsEnabled,
          };
          this.emit('ready', this.currentInfo);
          if (!settled) {
            settled = true;
            resolve(this.currentInfo);
          }
          return;
        }

        if (msg.type === 'tunnel:error') {
          const err = new Error(`[${msg.code}] ${msg.message}`);
          this.emit('tunnelError', err);
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }

        this.handleEdgeMessage(ws, msg);
      });

      ws.on('close', (code, reason) => {
        this.cleanupStreams();
        this.emit('disconnected', { code, reason: reason.toString('utf8') });
        if (!settled) {
          settled = true;
          reject(new Error(`Tunnel connection closed before registration (${code})`));
        }
        if (!this.closedByUser && this.reconnect) {
          this.scheduleReconnect();
        }
      });

      ws.on('error', (err) => {
        this.emit('error', err);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.closedByUser) return;
    const delay = Math.min(30_000, 800 * Math.pow(2, this.reconnectAttempts)) + Math.floor(Math.random() * 400);
    this.reconnectAttempts += 1;
    this.emit('reconnecting', { attempt: this.reconnectAttempts, delayMs: delay });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(() => {
        // Error handler and close handler will trigger next backoff
      });
    }, delay);
  }

  private handleEdgeMessage(ws: WebSocket, msg: TunnelMessage): void {
    switch (msg.type) {
      case 'ping': {
        if (ws.readyState === ws.OPEN) {
          ws.send(encodeMessage({ type: 'pong', ts: msg.ts }));
        }
        break;
      }
      case 'http:request': {
        this.proxyHttpRequestToLocal(ws, msg);
        break;
      }
      case 'http:request_body': {
        const req = this.localStreams.get(msg.streamId);
        if (req && !req.writableEnded) {
          req.write(Buffer.from(msg.chunkBase64, 'base64'));
        }
        break;
      }
      case 'http:request_end': {
        const req = this.localStreams.get(msg.streamId);
        if (req && !req.writableEnded) {
          req.end();
        }
        break;
      }
      case 'ws:open': {
        this.proxyWsToLocal(ws, msg);
        break;
      }
      case 'ws:frame': {
        const localWs = this.localWsMap.get(msg.streamId);
        if (localWs && localWs.readyState === localWs.OPEN) {
          const buf = Buffer.from(msg.dataBase64, 'base64');
          localWs.send(msg.isBinary ? buf : buf.toString('utf8'));
        }
        break;
      }
      case 'ws:close': {
        const localWs = this.localWsMap.get(msg.streamId);
        if (localWs) {
          this.localWsMap.delete(msg.streamId);
          if (localWs.readyState === localWs.OPEN) {
            localWs.close(msg.code || 1000, msg.reason || '');
          }
        }
        break;
      }
      default:
        break;
    }
  }

  private proxyHttpRequestToLocal(
    edgeWs: WebSocket,
    msg: Extract<TunnelMessage, { type: 'http:request' }>
  ): void {
    const startedAt = performance.now();
    const targetUrl = new URL(msg.path || '/', this.localOrigin);
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;

    const outgoingHeaders = sanitizeHeadersForProxy(msg.headers, { preserveHost: false });
    outgoingHeaders.host = targetUrl.host;

    const localReq = transport.request(
      targetUrl,
      {
        method: msg.method,
        headers: outgoingHeaders,
        rejectUnauthorized: isHttps ? this.rejectUnauthorizedLocal : undefined,
      },
      (localRes) => {
        const statusCode = localRes.statusCode || 200;
        if (edgeWs.readyState === edgeWs.OPEN) {
          edgeWs.send(
            encodeMessage({
              type: 'http:response_head',
              streamId: msg.streamId,
              statusCode,
              statusMessage: localRes.statusMessage,
              headers: sanitizeHeadersForProxy(localRes.headers, { preserveHost: true }),
            })
          );
        }

        localRes.on('data', (chunk: Buffer) => {
          if (edgeWs.readyState === edgeWs.OPEN) {
            edgeWs.send(
              encodeMessage({
                type: 'http:response_body',
                streamId: msg.streamId,
                chunkBase64: chunk.toString('base64'),
              })
            );
          }
        });

        localRes.on('end', () => {
          this.localStreams.delete(msg.streamId);
          if (edgeWs.readyState === edgeWs.OPEN) {
            edgeWs.send(encodeMessage({ type: 'http:response_end', streamId: msg.streamId }));
          }
          const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
          this.emit('request', {
            method: msg.method,
            path: msg.path,
            statusCode,
            durationMs,
          } satisfies TunnelAccessLog);
        });
      }
    );

    localReq.on('error', (err) => {
      this.localStreams.delete(msg.streamId);
      if (edgeWs.readyState === edgeWs.OPEN) {
        edgeWs.send(
          encodeMessage({
            type: 'http:error',
            streamId: msg.streamId,
            statusCode: 502,
            message: `Local origin unreachable (${this.localOrigin}): ${err.message}`,
          })
        );
      }
      const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
      this.emit('request', {
        method: msg.method,
        path: msg.path,
        statusCode: 502,
        durationMs,
      } satisfies TunnelAccessLog);
    });

    this.localStreams.set(msg.streamId, localReq);
    if (!msg.hasBody) {
      localReq.end();
    }
  }

  private proxyWsToLocal(
    edgeWs: WebSocket,
    msg: Extract<TunnelMessage, { type: 'ws:open' }>
  ): void {
    const localHttpUrl = new URL(msg.path || '/', this.localOrigin);
    localHttpUrl.protocol = localHttpUrl.protocol === 'https:' ? 'wss:' : 'ws:';

    const localWs = new WebSocket(localHttpUrl.toString(), msg.protocols, {
      headers: sanitizeHeadersForProxy(msg.headers, { preserveHost: false }),
      rejectUnauthorized: this.rejectUnauthorizedLocal,
    });
    this.localWsMap.set(msg.streamId, localWs);

    localWs.on('open', () => {
      if (edgeWs.readyState === edgeWs.OPEN) {
        edgeWs.send(
          encodeMessage({
            type: 'ws:opened',
            streamId: msg.streamId,
            protocol: localWs.protocol || undefined,
          })
        );
      }
    });

    localWs.on('message', (data, isBinary) => {
      if (edgeWs.readyState === edgeWs.OPEN) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        edgeWs.send(
          encodeMessage({
            type: 'ws:frame',
            streamId: msg.streamId,
            dataBase64: buf.toString('base64'),
            isBinary,
          })
        );
      }
    });

    localWs.on('close', (code, reason) => {
      this.localWsMap.delete(msg.streamId);
      if (edgeWs.readyState === edgeWs.OPEN) {
        edgeWs.send(
          encodeMessage({
            type: 'ws:close',
            streamId: msg.streamId,
            code,
            reason: reason.toString('utf8'),
          })
        );
      }
    });

    localWs.on('error', () => {
      this.localWsMap.delete(msg.streamId);
      if (edgeWs.readyState === edgeWs.OPEN) {
        edgeWs.send(
          encodeMessage({
            type: 'ws:close',
            streamId: msg.streamId,
            code: 1011,
            reason: 'Local WebSocket connection failed',
          })
        );
      }
    });
  }

  private cleanupStreams(): void {
    for (const req of this.localStreams.values()) {
      req.destroy();
    }
    this.localStreams.clear();
    for (const ws of this.localWsMap.values()) {
      ws.close();
    }
    this.localWsMap.clear();
  }

  async close(): Promise<void> {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupStreams();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      await new Promise<void>((resolve) => {
        if (ws.readyState === ws.CLOSED) {
          resolve();
          return;
        }
        ws.once('close', () => resolve());
        ws.close(1000, 'Client shutdown');
        setTimeout(resolve, 1000);
      });
    }
  }
}
