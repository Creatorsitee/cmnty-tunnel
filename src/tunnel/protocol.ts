import crypto from 'node:crypto';

export type HeaderMap = Record<string, string | string[]>;

export type TunnelMessage =
  | {
      type: 'tunnel:register';
      domain?: string;
      subdomain?: string;
      token?: string;
      localUrl?: string;
    }
  | {
      type: 'tunnel:registered';
      tunnelId: string;
      slug: string;
      domain: string;
      url: string;
      fallbackUrl: string;
      edgeHost: string;
      httpsEnabled: boolean;
    }
  | {
      type: 'tunnel:error';
      code: string;
      message: string;
    }
  | {
      type: 'ping';
      ts: number;
    }
  | {
      type: 'pong';
      ts: number;
    }
  | {
      type: 'http:request';
      streamId: string;
      method: string;
      path: string;
      headers: HeaderMap;
      hasBody: boolean;
    }
  | {
      type: 'http:request_body';
      streamId: string;
      chunkBase64: string;
    }
  | {
      type: 'http:request_end';
      streamId: string;
    }
  | {
      type: 'http:response_head';
      streamId: string;
      statusCode: number;
      statusMessage?: string;
      headers: HeaderMap;
    }
  | {
      type: 'http:response_body';
      streamId: string;
      chunkBase64: string;
    }
  | {
      type: 'http:response_end';
      streamId: string;
    }
  | {
      type: 'http:error';
      streamId: string;
      statusCode: number;
      message: string;
    }
  | {
      type: 'ws:open';
      streamId: string;
      path: string;
      headers: HeaderMap;
      protocols?: string[];
    }
  | {
      type: 'ws:opened';
      streamId: string;
      protocol?: string;
    }
  | {
      type: 'ws:frame';
      streamId: string;
      dataBase64: string;
      isBinary: boolean;
    }
  | {
      type: 'ws:close';
      streamId: string;
      code?: number;
      reason?: string;
    };

const ADJECTIVES = [
  'amber', 'brisk', 'calm', 'clear', 'coral', 'crisp', 'dawn', 'delta',
  'emerald', 'frost', 'gentle', 'golden', 'grand', 'harbor', 'ivory', 'jade',
  'keen', 'lucid', 'lunar', 'maple', 'meadow', 'misty', 'noble', 'nordic',
  'ocean', 'olive', 'opal', 'prism', 'quiet', 'rapid', 'river', 'silver',
  'solar', 'steady', 'swift', 'timber', 'velvet', 'vivid', 'wild', 'zenith',
];

const NOUNS = [
  'anchor', 'aurora', 'beacon', 'breeze', 'bridge', 'canyon', 'cedar', 'cloud',
  'comet', 'compass', 'cove', 'crest', 'current', 'dune', 'falcon', 'fjord',
  'forest', 'glacier', 'grove', 'horizon', 'island', 'lagoon', 'lantern', 'meadow',
  'nebula', 'oasis', 'orbit', 'peak', 'pebble', 'pine', 'planet', 'pond',
  'pulse', 'quartz', 'ridge', 'ripple', 'shore', 'spark', 'summit', 'valley',
];

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

export function generateSlug(existingSlugs?: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 24; attempt++) {
    const adj = ADJECTIVES[crypto.randomInt(0, ADJECTIVES.length)];
    const noun = NOUNS[crypto.randomInt(0, NOUNS.length)];
    const suffix = ADJECTIVES[crypto.randomInt(0, ADJECTIVES.length)];
    const candidate = `${adj}-${noun}-${suffix}`;
    if (!existingSlugs || !existingSlugs.has(candidate)) {
      return candidate;
    }
  }
  return `tunnel-${crypto.randomBytes(4).toString('hex')}`;
}

export function sanitizeSubdomain(input: string): string | null {
  const cleaned = input.trim().toLowerCase();
  if (cleaned.length < 2 || cleaned.length > 63) {
    return null;
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(cleaned)) {
    return null;
  }
  if (cleaned.startsWith('_')) {
    return null;
  }
  return cleaned;
}

export function sanitizeDomain(input: string): string | null {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^\*\./, '');

  if (!cleaned || cleaned.length > 253) {
    return null;
  }
  if (!/^[a-z0-9.-]+$/.test(cleaned) || !cleaned.includes('.')) {
    return null;
  }
  const labels = cleaned.split('.');
  if (labels.some((label) => !sanitizeSubdomain(label) && !/^[a-z0-9]$/.test(label))) {
    return null;
  }
  return cleaned;
}

export function normalizeLocalOrigin(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Local origin URL cannot be empty.');
  }
  if (/^\d{1,5}$/.test(trimmed)) {
    const port = Number(trimmed);
    if (port < 1 || port > 65535) {
      throw new Error(`Invalid port number: ${trimmed}`);
    }
    return `http://127.0.0.1:${port}`;
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  return parsed.origin;
}

export interface TunnelResolution {
  mode: 'subdomain' | 'path';
  slug: string;
  rewritePath: string;
  needsTrailingSlashRedirect?: boolean;
}

export interface ResolveTunnelInput {
  hostHeader: string | undefined;
  urlPath: string;
  activeSlugs: ReadonlySet<string>;
  slugDomains?: ReadonlyMap<string, string>;
  edgeHosts?: ReadonlySet<string>;
  refererHeader?: string | undefined;
  cookieHeader?: string | undefined;
  isWebSocketUpgrade?: boolean;
}

export function stripPort(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const first = hostHeader.split(',')[0]?.trim().toLowerCase() ?? '';
  if (first.startsWith('[')) {
    const endIdx = first.indexOf(']');
    return endIdx > 0 ? first.slice(0, endIdx + 1) : first;
  }
  const colonIdx = first.lastIndexOf(':');
  return colonIdx > 0 ? first.slice(0, colonIdx) : first;
}

function extractCookieSlug(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const match = /(?:^|;\s*)__cmnty_slug=([a-z0-9-]+)/i.exec(cookieHeader);
  return match ? match[1].toLowerCase() : null;
}

export function resolveTunnelTarget(input: ResolveTunnelInput): TunnelResolution | null {
  const hostname = stripPort(input.hostHeader);

  if (hostname) {
    const dotIdx = hostname.indexOf('.');
    if (dotIdx > 0) {
      const candidateSlug = hostname.slice(0, dotIdx);
      const restDomain = hostname.slice(dotIdx + 1);
      if (input.activeSlugs.has(candidateSlug)) {
        const expectedDomain = input.slugDomains?.get(candidateSlug);
        const isEdgeHost = input.edgeHosts?.has(hostname) ?? false;
        if (!isEdgeHost && (!expectedDomain || expectedDomain === restDomain || restDomain.endsWith(`.${expectedDomain}`))) {
          return {
            mode: 'subdomain',
            slug: candidateSlug,
            rewritePath: input.urlPath || '/',
          };
        }
      }
    }
  }

  const match = /^\/t\/([a-z0-9-]+)(\/.*|\?.*)?$/i.exec(input.urlPath);
  if (match) {
    const slug = match[1].toLowerCase();
    const tail = match[2] ?? '';
    const rewritePath = tail.startsWith('?') ? `/${tail}` : tail || '/';
    const needsTrailingSlashRedirect = tail === '';
    return {
      mode: 'path',
      slug,
      rewritePath,
      needsTrailingSlashRedirect,
    };
  }

  if (!input.urlPath.startsWith('/_tunnel/') && !input.urlPath.startsWith('/.well-known/acme-challenge/')) {
    if (input.refererHeader) {
      try {
        const refUrl = new URL(input.refererHeader);
        const refHost = stripPort(refUrl.host);
        if (!hostname || refHost === hostname) {
          const refMatch = /^\/t\/([a-z0-9-]+)(?:\/|$)/i.exec(refUrl.pathname);
          if (refMatch) {
            const slug = refMatch[1].toLowerCase();
            if (input.activeSlugs.has(slug)) {
              return {
                mode: 'path',
                slug,
                rewritePath: input.urlPath || '/',
              };
            }
          }
        }
      } catch {
        // Ignore malformed Referer
      }
    }

    if (input.isWebSocketUpgrade) {
      const cookieSlug = extractCookieSlug(input.cookieHeader);
      if (cookieSlug && input.activeSlugs.has(cookieSlug)) {
        return {
          mode: 'path',
          slug: cookieSlug,
          rewritePath: input.urlPath || '/',
        };
      }
    }
  }

  return null;
}

export function sanitizeHeadersForProxy(
  rawHeaders: Record<string, string | string[] | undefined>,
  options?: { preserveHost?: boolean }
): HeaderMap {
  const out: HeaderMap = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (!options?.preserveHost && lower === 'host') continue;
    out[lower] = value;
  }
  return out;
}

export function encodeMessage(msg: TunnelMessage): string {
  return JSON.stringify(msg);
}

export function decodeMessage(raw: string | Buffer): TunnelMessage | null {
  try {
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) {
      return null;
    }
    return parsed as TunnelMessage;
  } catch {
    return null;
  }
}
