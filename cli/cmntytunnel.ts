#!/usr/bin/env node
import { CmntyTunnelClient, type TunnelAccessLog, type TunnelRegisteredInfo } from '../src/tunnel/client.ts';

function parseArgs(argv: string[]) {
  const args = argv.slice(2);
  const command = args[0] && !args[0].startsWith('-') ? args[0] : 'tunnel';
  const flags: Record<string, string | boolean> = {};

  for (let i = command === args[0] && args[0] && !args[0].startsWith('-') ? 1 : 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('-')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx > 0) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.replace(/^-+/, '');
    const next = args[i + 1];
    if (next && !next.startsWith('-')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { command, flags };
}

function logLine(level: 'INF' | 'WRN' | 'ERR', message: string): void {
  const ts = new Date().toISOString();
  console.log(`${ts} ${level} ${message}`);
}

function printBanner(info: TunnelRegisteredInfo, localUrl: string): void {
  const line = '+--------------------------------------------------------------------------+';
  const pad = (text: string) => `|  ${text.padEnd(70)}  |`;
  console.log('');
  console.log(line);
  console.log(pad('Cmnty Tunnel active. Public HTTPS endpoint:'));
  console.log(pad(''));
  console.log(pad(`  ${info.url}`));
  if (info.fallbackUrl && info.fallbackUrl !== info.url) {
    console.log(pad(`  Alternate: ${info.fallbackUrl}`));
  }
  console.log(pad(''));
  console.log(pad(`Origin    : ${localUrl}`));
  console.log(pad(`Gateway   : ${info.edgeHost}`));
  console.log(pad(`Tunnel ID : ${info.tunnelId}`));
  console.log(line);
  console.log('');
}

function printHelp(): void {
  console.log(`
Cmnty Tunnel CLI

Usage:
  cmnty tunnel --url <local-url> [options]
  cmntytunnel --url <local-url> [options]

Options:
  --url <url>           Local HTTP/HTTPS origin (e.g. http://localhost:8080 or 8080)
  --subdomain <slug>    Request a specific subdomain slug
  --domain <domain>     Request a specific configured gateway domain
  --edge <ws-url>       Gateway WebSocket endpoint override
  --token <secret>      Authentication token if required by the gateway
  --no-tls-verify       Skip TLS verification for self-signed local origins
  --help                Display this help message
`);
}

async function main() {
  const { command, flags } = parseArgs(process.argv);

  if (flags.help || flags.h || command === 'help') {
    printHelp();
    process.exit(0);
  }

  if (command !== 'tunnel') {
    console.error(`Unknown command: ${command}. Run "cmnty tunnel --help" for usage.`);
    process.exit(1);
  }

  const localUrl =
    (typeof flags.url === 'string' && flags.url) ||
    (typeof flags.port === 'string' && flags.port) ||
    process.env.LOCAL_URL;

  if (!localUrl) {
    printHelp();
    console.error('Error: --url is required (example: cmnty tunnel --url http://localhost:8080).');
    process.exit(1);
  }

  const edgeUrl =
    (typeof flags.edge === 'string' && flags.edge) ||
    process.env.CMNTY_TUNNEL_EDGE_URL ||
    process.env.TUNNEL_EDGE_URL ||
    'ws://127.0.0.1:3000/_tunnel/connect';

  const domain =
    (typeof flags.domain === 'string' && flags.domain) ||
    process.env.CMNTY_TUNNEL_DOMAIN ||
    process.env.TUNNEL_DOMAIN ||
    undefined;

  const subdomain = typeof flags.subdomain === 'string' ? flags.subdomain : undefined;
  const token =
    (typeof flags.token === 'string' && flags.token) ||
    process.env.CMNTY_TUNNEL_AUTH_TOKEN ||
    process.env.TUNNEL_AUTH_TOKEN ||
    undefined;
  const rejectUnauthorizedLocal = !Boolean(flags['no-tls-verify']);

  logLine('INF', `Initializing tunnel for origin ${localUrl}`);
  logLine('INF', `Connecting to gateway ${edgeUrl}`);

  const client = new CmntyTunnelClient({
    localUrl,
    edgeUrl,
    domain,
    subdomain,
    token,
    rejectUnauthorizedLocal,
    reconnect: true,
  });

  client.on('ready', (info: TunnelRegisteredInfo) => {
    printBanner(info, localUrl);
    logLine('INF', 'Tunnel session established. Forwarding requests.');
  });

  client.on('request', (entry: TunnelAccessLog) => {
    logLine('INF', `${entry.statusCode} | ${entry.method.padEnd(6)} | ${entry.path} (${entry.durationMs}ms)`);
  });

  client.on('reconnecting', ({ attempt, delayMs }: { attempt: number; delayMs: number }) => {
    logLine('WRN', `Connection interrupted. Reconnecting (attempt ${attempt}) in ${delayMs}ms.`);
  });

  client.on('error', (err: Error) => {
    logLine('ERR', err.message);
  });

  await client.connect();

  const shutdown = async () => {
    logLine('INF', 'Closing tunnel session.');
    await client.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('Cmnty Tunnel exited with error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
