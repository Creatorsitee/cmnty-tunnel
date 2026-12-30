import crypto from 'node:crypto';

export type HeaderMap = Record<string, string | string[]>;

export type TunnelMessage =
  | {
      type: 'tunnel:register';
      domain?: string;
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

function isValidDomainLabel(label: string): boolean {
  if (label.length < 1 || label.length > 63) {
    return false;
  }
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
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
  if (labels.some((label) => !isValidDomainLabel(label))) {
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
  needsPathPrefixRedirect?: boolean;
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
  isDocumentNavigation?: boolean;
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
    let refererIsRootPage = false;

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
                ...(input.isDocumentNavigation ? { needsPathPrefixRedirect: true } : {}),
              };
            }
          } else if (refUrl.pathname === '/' || refUrl.pathname === '/index.html') {
            refererIsRootPage = true;
          }
        }
      } catch {
        // Ignore malformed Referer
      }
    }

    const cookieSlug = extractCookieSlug(input.cookieHeader);
    if (cookieSlug && input.activeSlugs.has(cookieSlug)) {
      if (input.isWebSocketUpgrade) {
        return {
          mode: 'path',
          slug: cookieSlug,
          rewritePath: input.urlPath || '/',
        };
      }

      if (input.urlPath !== '/' && input.urlPath !== '/index.html') {
        if (input.isDocumentNavigation) {
          return {
            mode: 'path',
            slug: cookieSlug,
            rewritePath: input.urlPath,
            needsPathPrefixRedirect: true,
          };
        }
        if (!refererIsRootPage) {
          return {
            mode: 'path',
            slug: cookieSlug,
            rewritePath: input.urlPath,
          };
        }
      }
    }
  }

  return null;
}

export function rewriteLocationForPathTunnel(
  locationHeader: string,
  slug: string,
  edgeHostHeader?: string
): string {
  const prefix = `/t/${slug}`;
  const trimmed = locationHeader.trim();
  if (!trimmed) return locationHeader;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    if (trimmed === prefix || trimmed.startsWith(`${prefix}/`) || trimmed.startsWith(`${prefix}?`)) {
      return trimmed;
    }
    return `${prefix}${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    const locHost = parsed.hostname.toLowerCase();
    const edgeHost = stripPort(edgeHostHeader);
    const isLocalOrigin = locHost === 'localhost' || locHost === '127.0.0.1' || locHost === '0.0.0.0';
    const isSameEdgeHost = Boolean(edgeHost) && locHost === edgeHost;

    if (isLocalOrigin || isSameEdgeHost) {
      const pathAndQuery = `${parsed.pathname || '/'}${parsed.search}${parsed.hash}`;
      if (
        pathAndQuery === prefix ||
        pathAndQuery.startsWith(`${prefix}/`) ||
        pathAndQuery.startsWith(`${prefix}?`)
      ) {
        return pathAndQuery;
      }
      return `${prefix}${pathAndQuery}`;
    }
  } catch {
    // Keep non-URL relative values as-is
  }

  return locationHeader;
}

export function buildPathTunnelClientShim(slug: string): string {
  const prefix = `/t/${slug}`;
  const prefixJson = JSON.stringify(prefix);
  return `<script data-cmnty-path-shim="1">(function(){var P=${prefixJson};function W(u){if(typeof u!=="string")return u;if(!u||u[0]==="#"||u.indexOf("data:")===0||u.indexOf("blob:")===0||u.indexOf("mailto:")===0||u.indexOf("javascript:")===0)return u;if(u.indexOf("//")===0)return u;if(u.indexOf("http://")===0||u.indexOf("https://")===0||u.indexOf("ws://")===0||u.indexOf("wss://")===0){try{var x=new URL(u);if(x.host===location.host){var rp=x.pathname+x.search+x.hash;if(rp!==P&&rp.indexOf(P+"/")!==0&&rp.indexOf(P+"?")!==0&&rp.indexOf("/_tunnel/")!==0){return x.protocol+"//"+x.host+P+rp;}}}catch(e){}return u;}if(u[0]==="/"){if(u===P||u.indexOf(P+"/")===0||u.indexOf(P+"?")===0||u.indexOf("/_tunnel/")===0)return u;return P+u;}return u;}var hP=history.pushState,hR=history.replaceState;history.pushState=function(s,t,u){return hP.call(this,s,t,u!=null?W(String(u)):u);};history.replaceState=function(s,t,u){return hR.call(this,s,t,u!=null?W(String(u)):u);};if(window.fetch){var oF=window.fetch;window.fetch=function(i,n){if(typeof i==="string"){i=W(i);}else if(typeof URL!=="undefined"&&i instanceof URL){i=W(i.href);}else if(i&&typeof i==="object"&&typeof i.url==="string"){var nu=W(i.url);if(nu!==i.url){try{i=new Request(nu,i);}catch(e){}}}return oF.call(this,i,n);};}if(window.XMLHttpRequest){var oO=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var args=Array.prototype.slice.call(arguments);if(typeof u==="string")args[1]=W(u);return oO.apply(this,args);};}if(window.WebSocket){var oW=window.WebSocket;window.WebSocket=function(u,pr){return pr!==undefined?new oW(W(String(u)),pr):new oW(W(String(u)));};window.WebSocket.prototype=oW.prototype;}document.addEventListener("click",function(ev){var el=ev.target&&ev.target.closest?ev.target.closest("a[href]"):null;if(!el)return;var raw=el.getAttribute("href");if(raw&&raw[0]==="/"&&raw.indexOf("//")!==0){var nw=W(raw);if(nw!==raw)el.setAttribute("href",nw);}},true);document.addEventListener("submit",function(ev){var fm=ev.target;if(!fm||!fm.getAttribute)return;var act=fm.getAttribute("action");if(act&&act[0]==="/"&&act.indexOf("//")!==0){var nw=W(act);if(nw!==act)fm.setAttribute("action",nw);}},true);})();</script>`;
}

export function rewriteHtmlForPathTunnel(html: string, slug: string): string {
  const prefix = `/t/${slug}`;
  const escapedSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const attrRegex = new RegExp(
    `(\\b(?:href|src|action|formaction|poster)\\s*=\\s*)(["'])\\/(?!\\/|t\\/${escapedSlug}(?:\\/|$|\\?|#)|_tunnel\\/)([^"']*)\\2`,
    'gi'
  );

  let updated = html.replace(attrRegex, `$1$2${prefix}/$3$2`);

  const metaRefreshRegex = new RegExp(
    `(<meta[^>]*http-equiv\\s*=\\s*["']?refresh["']?[^>]*content\\s*=\\s*["'][^"']*?url=)\\/(?!\\/|t\\/${escapedSlug}(?:\\/|$|\\?|#))([^"']*)`,
    'gi'
  );
  updated = updated.replace(metaRefreshRegex, `$1${prefix}/$2`);

  if (!updated.includes('data-cmnty-path-shim')) {
    const shim = buildPathTunnelClientShim(slug);
    if (/<head[^>]*>/i.test(updated)) {
      updated = updated.replace(/<head[^>]*>/i, (m) => `${m}${shim}`);
    } else if (/<html[^>]*>/i.test(updated)) {
      updated = updated.replace(/<html[^>]*>/i, (m) => `${m}${shim}`);
    } else {
      updated = `${shim}${updated}`;
    }
  }

  return updated;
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
