import { normalizeLocalOrigin } from './protocol.ts';

export interface ParsedCliInvocation {
  command: string;
  positionals: string[];
  urls: string[];
  domain?: string;
  edge?: string;
  token?: string;
  name?: string;
  lines?: number;
  daemon: boolean;
  verbose: boolean;
  noTlsVerify: boolean;
  help: boolean;
  version: boolean;
  internalWorker: boolean;
  hasCustomSlugAttempt: boolean;
}

export interface TunnelServiceTarget {
  localOrigin: string;
}

const VALUE_FLAGS = new Set([
  'url',
  'u',
  'port',
  'p',
  'domain',
  'edge',
  'token',
  'name',
  'lines',
  'n',
]);

export function parseCliArgs(argv: string[]): ParsedCliInvocation {
  const raw = argv.slice(2);
  let idx = 0;
  let command = 'tunnel';
  const positionals: string[] = [];

  if (raw.length === 0) {
    return {
      command,
      positionals,
      urls: [],
      daemon: false,
      verbose: false,
      noTlsVerify: false,
      help: true,
      version: false,
      internalWorker: false,
      hasCustomSlugAttempt: false,
    };
  }

  if (raw[0] && !raw[0].startsWith('-')) {
    command = raw[0];
    idx = 1;
  }

  const urls: string[] = [];
  let domain: string | undefined;
  let edge: string | undefined;
  let token: string | undefined;
  let name: string | undefined;
  let lines: number | undefined;
  let daemon = command === 'tunnel' || command === 'cmntytunnel';
  let verbose = false;
  let noTlsVerify = false;
  let help = command === 'help';
  let version = command === 'version';
  let internalWorker = false;
  let hasCustomSlugAttempt = false;

  const assignFlag = (key: string, value: string) => {
    switch (key) {
      case 'url':
      case 'u':
      case 'port':
      case 'p':
        for (const part of value.split(',')) {
          const trimmed = part.trim();
          if (trimmed) urls.push(trimmed);
        }
        break;
      case 'subdomain':
      case 's':
      case 'slug':
        hasCustomSlugAttempt = true;
        break;
      case 'domain':
        domain = value;
        break;
      case 'edge':
        edge = value;
        break;
      case 'token':
        token = value;
        break;
      case 'name':
        name = value;
        break;
      case 'lines':
      case 'n': {
        const parsedLines = Number(value);
        if (Number.isFinite(parsedLines) && parsedLines > 0) {
          lines = Math.floor(parsedLines);
        }
        break;
      }
      default:
        break;
    }
  };

  for (; idx < raw.length; idx++) {
    const arg = raw[idx];
    if (!arg.startsWith('-')) {
      positionals.push(arg);
      continue;
    }

    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      version = true;
      continue;
    }
    if (arg === '-d' || arg === '--daemon' || arg === '--background') {
      daemon = true;
      continue;
    }
    if (arg === '--verbose' || arg === '-V') {
      verbose = true;
      continue;
    }
    if (arg === '--no-tls-verify') {
      noTlsVerify = true;
      continue;
    }
    if (arg === '--internal-daemon-worker') {
      internalWorker = true;
      daemon = false;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    if (eqIdx > 0) {
      const key = arg.slice(0, eqIdx).replace(/^-+/, '');
      const val = arg.slice(eqIdx + 1);
      assignFlag(key, val);
      continue;
    }

    const key = arg.replace(/^-+/, '');
    if (key === 'subdomain' || key === 's' || key === 'slug') {
      hasCustomSlugAttempt = true;
      if (raw[idx + 1] && !raw[idx + 1].startsWith('-')) {
        idx += 1;
      }
      continue;
    }

    const next = raw[idx + 1];
    if (VALUE_FLAGS.has(key) && next && !next.startsWith('-')) {
      assignFlag(key, next);
      idx += 1;
    }
  }

  return {
    command,
    positionals,
    urls,
    domain,
    edge,
    token,
    name,
    lines,
    daemon,
    verbose,
    noTlsVerify,
    help,
    version,
    internalWorker,
    hasCustomSlugAttempt,
  };
}

export function resolveServiceTargets(rawUrls: string[]): TunnelServiceTarget[] {
  return rawUrls.map((entry) => {
    const trimmed = entry.trim();
    if (/^[a-zA-Z0-9-]+=.+$/.test(trimmed)) {
      throw new Error(
        `Format slug kustom (${trimmed}) tidak didukung. Gunakan URL atau nomor port secara langsung (contoh: --url http://127.0.0.1:3200).`
      );
    }
    return {
      localOrigin: normalizeLocalOrigin(trimmed),
    };
  });
}
