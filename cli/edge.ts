#!/usr/bin/env node
import { startStandaloneEdgeServer } from '../src/tunnel/standaloneEdge.ts';

function parseFlags(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('-')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx > 0) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.replace(/^-+/, '');
    const next = argv[i + 1];
    if (next && !next.startsWith('-')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

async function main() {
  const flags = parseFlags(process.argv);
  if (flags.help || flags.h) {
    console.log(`
Cmnty Tunnel Edge Server (Admin Only)

Usage:
  npm run edge -- --domain <domain> [--https] [--email <email>] [--cf-token <token>]

Options:
  --domain <domain>     Root domain for automatic *.domain random subdomains
  --https               Enable ACME Let's Encrypt TLS on ports 80 and 443
  --email <email>       ACME contact email address
  --cf-token <token>    Cloudflare DNS API token for wildcard DNS-01 certificates
  --port <port>         HTTP/WS gateway port (default: 3000)
  --token <secret>      Require client authentication token
  --staging             Use Let's Encrypt staging directory
`);
    process.exit(0);
  }

  await startStandaloneEdgeServer({
    port: typeof flags.port === 'string' ? Number(flags.port) : undefined,
    autoHttps: Boolean(flags.https) || process.env.AUTO_HTTPS === 'true',
    domain: typeof flags.domain === 'string' ? flags.domain : undefined,
    email: typeof flags.email === 'string' ? flags.email : undefined,
    cloudflareDnsToken: typeof flags['cf-token'] === 'string' ? flags['cf-token'] : undefined,
    staging: Boolean(flags.staging),
    authToken: typeof flags.token === 'string' ? flags.token : undefined,
  });
}

main().catch((err) => {
  console.error('[Cmnty Tunnel Edge] Startup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
