#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CmntyTunnelClient,
  type TunnelAccessLog,
  type TunnelRegisteredInfo,
} from '../src/tunnel/client.ts';
import {
  parseCliArgs,
  resolveServiceTargets,
  type TunnelServiceTarget,
} from '../src/tunnel/cliArgs.ts';

const CLI_VERSION = '1.0.0';

interface DaemonServiceRecord {
  localOrigin: string;
  url: string;
  fallbackUrl: string;
  slug: string;
  tunnelId: string;
}

interface DaemonEntry {
  id: string;
  pid: number | null;
  lastPid?: number;
  status: 'running' | 'stopped';
  runId: string;
  name?: string;
  edgeUrl: string;
  domain?: string;
  token?: string;
  noTlsVerify?: boolean;
  localOrigins: string[];
  startedAt: string;
  stoppedAt?: string;
  logFile: string;
  services: DaemonServiceRecord[];
}

function getStateDir(): string {
  return path.join(os.homedir(), '.cmntytunnel');
}

function getStateFile(): string {
  return path.join(getStateDir(), 'tunnels.json');
}

function getLogsDir(): string {
  return path.join(getStateDir(), 'logs');
}

function ensureStateDirs(): void {
  fs.mkdirSync(getLogsDir(), { recursive: true });
}

function isPidAlive(pid: number | null): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function writeDaemonEntries(entries: DaemonEntry[]): void {
  ensureStateDirs();
  fs.writeFileSync(getStateFile(), JSON.stringify(entries, null, 2), 'utf8');
}

function normalizeEntry(raw: Partial<DaemonEntry>, fallbackIdx: number): DaemonEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const services = Array.isArray(raw.services) ? raw.services : [];
  const localOrigins =
    Array.isArray(raw.localOrigins) && raw.localOrigins.length > 0
      ? raw.localOrigins
      : services.map((s) => s.localOrigin).filter(Boolean);

  if (localOrigins.length === 0 || !raw.edgeUrl) return null;

  const pid = typeof raw.pid === 'number' ? raw.pid : null;
  const alive = isPidAlive(pid);
  const status: 'running' | 'stopped' =
    raw.status === 'stopped' ? 'stopped' : alive ? 'running' : 'stopped';

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : String(fallbackIdx + 1),
    pid: status === 'running' ? pid : null,
    lastPid: typeof raw.lastPid === 'number' ? raw.lastPid : status === 'stopped' && pid ? pid : undefined,
    status,
    runId: typeof raw.runId === 'string' ? raw.runId : String(Date.now()),
    name: typeof raw.name === 'string' && raw.name ? raw.name : undefined,
    edgeUrl: raw.edgeUrl,
    domain: typeof raw.domain === 'string' && raw.domain ? raw.domain : undefined,
    token: typeof raw.token === 'string' && raw.token ? raw.token : undefined,
    noTlsVerify: Boolean(raw.noTlsVerify),
    localOrigins,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : new Date().toISOString(),
    stoppedAt: typeof raw.stoppedAt === 'string' ? raw.stoppedAt : undefined,
    logFile: typeof raw.logFile === 'string' ? raw.logFile : '',
    services,
  };
}

function readDaemonEntries(): DaemonEntry[] {
  const stateFile = getStateFile();
  if (!fs.existsSync(stateFile)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    let dirty = false;
    const normalized: DaemonEntry[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = normalizeEntry(parsed[i] as Partial<DaemonEntry>, i);
      if (!item) {
        dirty = true;
        continue;
      }
      if (parsed[i]?.status !== item.status || parsed[i]?.pid !== item.pid) {
        dirty = true;
      }
      normalized.push(item);
    }
    if (dirty) {
      writeDaemonEntries(normalized);
    }
    return normalized;
  } catch {
    return [];
  }
}

function allocateNextEntryId(entries: DaemonEntry[]): string {
  let maxId = 0;
  for (const entry of entries) {
    const n = Number(entry.id);
    if (Number.isInteger(n) && n > maxId) {
      maxId = n;
    }
  }
  return String(maxId + 1);
}

function upsertDaemonEntry(entry: DaemonEntry): void {
  const entries = readDaemonEntries().filter(
    (item) => item.id !== entry.id && !(entry.pid !== null && item.pid === entry.pid)
  );
  entries.push(entry);
  writeDaemonEntries(entries);
}

function markEntryStoppedByPid(pid: number): void {
  const entries = readDaemonEntries();
  let changed = false;
  for (const entry of entries) {
    if (entry.pid === pid) {
      entry.status = 'stopped';
      entry.lastPid = pid;
      entry.pid = null;
      entry.stoppedAt = new Date().toISOString();
      changed = true;
    }
  }
  if (changed) {
    writeDaemonEntries(entries);
  }
}

function matchesEntry(entry: DaemonEntry, targetArg: string): boolean {
  return (
    entry.id === targetArg ||
    entry.name === targetArg ||
    (entry.pid !== null && String(entry.pid) === targetArg) ||
    (entry.lastPid !== undefined && String(entry.lastPid) === targetArg)
  );
}

function logLine(level: 'INF' | 'WRN' | 'ERR', message: string): void {
  const ts = new Date().toISOString();
  console.log(`${ts} ${level} ${message}`);
}

function printServiceBanner(info: TunnelRegisteredInfo, localOrigin: string): void {
  const line = '+--------------------------------------------------------------------------+';
  const pad = (text: string) => `|  ${text.padEnd(70)}  |`;
  console.log('');
  console.log(line);
  console.log(pad('Cmnty Tunnel active. Public HTTPS endpoint (random slug):'));
  console.log(pad(''));
  console.log(pad(`  ${info.url}`));
  if (info.fallbackUrl && info.fallbackUrl !== info.url) {
    console.log(pad(`  Alternate: ${info.fallbackUrl}`));
  }
  console.log(pad(''));
  console.log(pad(`Origin    : ${localOrigin}`));
  console.log(pad(`Server    : ${info.edgeHost}`));
  console.log(pad(`Slug      : ${info.slug}`));
  console.log(pad(`Tunnel ID : ${info.tunnelId}`));
  console.log(line);
  console.log('');
}

function printHelp(): void {
  console.log(`
Cmnty Tunnel CLI v${CLI_VERSION}

Setiap sesi tunnel menggunakan nama slug acak secara otomatis.

Perintah Utama:
  cmnty tunnel --url <url> [opsi]            Membuat dan menjalankan tunnel baru
  cmntytunnel  --url <url> [opsi]            Alias untuk "cmnty tunnel"

Manajemen Proses:
  cmnty list                                 Menampilkan daftar tunnel aktif dan nonaktif (alias: ps, status)
  cmnty stop <id|pid|nama|all>               Menonaktifkan tunnel yang sedang berjalan
  cmnty start <id|pid|nama|all>              Mengaktifkan kembali tunnel yang dinonaktifkan dengan "cmnty stop"
  cmnty logs [id|pid|nama] [-n <baris>]      Menampilkan log tunnel (bawaan: 40 baris)
  cmnty remove <id|pid|nama|all>             Menghapus riwayat tunnel nonaktif (alias: rm)
  cmnty version                              Menampilkan versi CLI
  cmnty help                                 Menampilkan dokumentasi bantuan ini

Multi-Layanan HTTP:
  cmnty tunnel --url http://127.0.0.1:3200 --url http://127.0.0.1:8080
  cmnty tunnel --url 3200,5173,8080 --name kumpulan-layanan

Parameter:
  -u, --url <url>       Alamat origin lokal atau nomor port (mendukung koma dan pengulangan flag)
  -p, --port <port>     Alias untuk --url apabila hanya mencantumkan port
      --name <label>    Label identifikasi sesi untuk list, stop, start, logs, dan remove
      --domain <dom>    Menentukan domain apabila server mengelola lebih dari satu domain
      --edge <ws-url>   Menentukan alamat WebSocket server tujuan
      --token <secret>  Token autentikasi apabila server menerapkan pembatasan akses
      --no-tls-verify   Menonaktifkan verifikasi sertifikat TLS untuk origin HTTPS lokal
  -V, --verbose         Menampilkan log status koneksi dan permintaan HTTP
  -n, --lines <jumlah>  Jumlah baris log pada "cmnty logs" (bawaan: 40)
  -v, --version         Menampilkan versi CLI
  -h, --help            Menampilkan dokumentasi bantuan ini
`);
}

function handleListCommand(): void {
  const entries = readDaemonEntries();
  if (entries.length === 0) {
    console.log('Belum ada tunnel tersimpan.');
    return;
  }

  console.log('');
  for (const entry of entries) {
    const label = entry.name ? ` (${entry.name})` : '';
    if (entry.status === 'running' && entry.pid !== null) {
      console.log(`PID ${entry.pid}${label} [aktif] · id ${entry.id} · started ${entry.startedAt}`);
      for (const svc of entry.services) {
        console.log(`  - ${svc.localOrigin} -> ${svc.url}`);
        if (svc.fallbackUrl && svc.fallbackUrl !== svc.url) {
          console.log(`    Alternate: ${svc.fallbackUrl}`);
        }
      }
    } else {
      const prevPid = entry.lastPid ? ` · last PID ${entry.lastPid}` : '';
      const stoppedInfo = entry.stoppedAt ? ` · stopped ${entry.stoppedAt}` : '';
      console.log(`id ${entry.id}${label} [nonaktif]${prevPid}${stoppedInfo}`);
      for (const origin of entry.localOrigins) {
        console.log(`  - ${origin}`);
      }
    }
    if (entry.logFile) {
      console.log(`  Log: ${entry.logFile}`);
    }
    console.log('');
  }
}

function handleLogsCommand(targetArg?: string, lineCount = 40): void {
  const entries = readDaemonEntries();
  if (entries.length === 0) {
    console.log('Belum ada tunnel tersimpan.');
    return;
  }

  const selected = targetArg
    ? entries.filter((e) => matchesEntry(e, targetArg))
    : [entries[entries.length - 1]];

  if (selected.length === 0) {
    console.error(`Tidak ditemukan tunnel dengan penanda "${targetArg}".`);
    process.exit(1);
  }

  for (const entry of selected) {
    const label = entry.name ? ` [${entry.name}]` : '';
    const pidLabel = entry.pid !== null ? `PID ${entry.pid}` : `id ${entry.id} (nonaktif)`;
    console.log(`=== ${pidLabel}${label} (${entry.logFile}) ===`);
    if (entry.logFile && fs.existsSync(entry.logFile)) {
      const lines = fs.readFileSync(entry.logFile, 'utf8').trimEnd().split('\n');
      console.log(lines.slice(-lineCount).join('\n'));
    } else {
      console.log('(Log file not found)');
    }
    console.log('');
  }
}

function handleStopCommand(targetArg?: string): void {
  const entries = readDaemonEntries();
  const runningEntries = entries.filter((e) => e.status === 'running' && e.pid !== null);
  if (runningEntries.length === 0) {
    console.log('Tidak ada tunnel aktif untuk dinonaktifkan.');
    return;
  }

  if (!targetArg) {
    console.error('Usage: cmnty stop <id|pid|nama|all>');
    process.exit(1);
  }

  const targets =
    targetArg === 'all'
      ? runningEntries
      : runningEntries.filter((e) => matchesEntry(e, targetArg));

  if (targets.length === 0) {
    console.error(`Tidak ditemukan tunnel aktif dengan penanda "${targetArg}".`);
    process.exit(1);
  }

  const now = new Date().toISOString();
  for (const entry of targets) {
    const pid = entry.pid!;
    try {
      process.kill(pid, 'SIGTERM');
      entry.lastPid = pid;
      entry.pid = null;
      entry.status = 'stopped';
      entry.stoppedAt = now;
      console.log(`Tunnel dinonaktifkan (id ${entry.id}, PID ${pid}).`);
    } catch (err) {
      console.error(
        `Gagal menonaktifkan PID ${pid}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  writeDaemonEntries(entries);
}

function handleRemoveCommand(targetArg?: string): void {
  const entries = readDaemonEntries();
  if (entries.length === 0) {
    console.log('Belum ada tunnel tersimpan.');
    return;
  }

  if (!targetArg) {
    console.error('Usage: cmnty remove <id|pid|nama|all>');
    process.exit(1);
  }

  const targets =
    targetArg === 'all'
      ? entries.filter((e) => e.status === 'stopped')
      : entries.filter((e) => matchesEntry(e, targetArg));

  if (targets.length === 0) {
    console.error(`Tidak ditemukan tunnel nonaktif dengan penanda "${targetArg}".`);
    process.exit(1);
  }

  const activeTargets = targets.filter((e) => e.status === 'running');
  if (activeTargets.length > 0) {
    console.error('Nonaktifkan tunnel terlebih dahulu dengan "cmnty stop" sebelum menghapusnya.');
    process.exit(1);
  }

  const removeIds = new Set(targets.map((e) => e.id));
  writeDaemonEntries(entries.filter((e) => !removeIds.has(e.id)));
  console.log(`Berhasil menghapus ${targets.length} riwayat tunnel.`);
}

async function launchDaemonParent(
  targets: TunnelServiceTarget[],
  opts: {
    entryId?: string;
    edgeUrl: string;
    domain?: string;
    token?: string;
    name?: string;
    noTlsVerify: boolean;
    verbose: boolean;
  }
): Promise<void> {
  ensureStateDirs();
  const entries = readDaemonEntries();
  const entryId = opts.entryId || allocateNextEntryId(entries);
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const logFile = path.join(getLogsDir(), `tunnel-${runId}.log`);
  const statusFile = path.join(os.tmpdir(), `cmnty-daemon-${runId}.json`);
  const logFd = fs.openSync(logFile, 'a');

  const workerArgs: string[] = [
    ...process.execArgv,
    process.argv[1],
    'tunnel',
    '--internal-daemon-worker',
    '--edge',
    opts.edgeUrl,
  ];
  for (const target of targets) {
    workerArgs.push('--url', target.localOrigin);
  }
  if (opts.domain) workerArgs.push('--domain', opts.domain);
  if (opts.token) workerArgs.push('--token', opts.token);
  if (opts.name) workerArgs.push('--name', opts.name);
  if (opts.noTlsVerify) workerArgs.push('--no-tls-verify');
  if (opts.verbose) workerArgs.push('--verbose');

  const child = spawn(process.execPath, workerArgs, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: {
      ...process.env,
      CMNTY_DAEMON_ENTRY_ID: entryId,
      CMNTY_DAEMON_RUN_ID: runId,
      CMNTY_DAEMON_LOG_FILE: logFile,
      CMNTY_DAEMON_STATUS_FILE: statusFile,
    },
  });
  fs.closeSync(logFd);
  child.unref();

  const deadline = Date.now() + 15_000;
  let startupPayload:
    | { ok: true; services: DaemonServiceRecord[] }
    | { ok: false; error: string }
    | null = null;

  while (Date.now() < deadline) {
    if (fs.existsSync(statusFile)) {
      try {
        startupPayload = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
        break;
      } catch {
        // Wait for write completion
      }
    }
    if (child.pid && !isPidAlive(child.pid)) {
      break;
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  try {
    if (fs.existsSync(statusFile)) fs.unlinkSync(statusFile);
  } catch {
    // Ignore temp file cleanup errors
  }

  if (!startupPayload || !startupPayload.ok) {
    const errMsg =
      startupPayload && !startupPayload.ok
        ? startupPayload.error
        : 'Timed out waiting for tunnel startup.';
    console.error(`Error: ${errMsg}`);
    if (fs.existsSync(logFile)) {
      const logTail = fs.readFileSync(logFile, 'utf8').trim();
      if (logTail) console.error(`\nLog output:\n${logTail}`);
    }
    process.exit(1);
  }

  if (!opts.verbose) {
    for (const svc of startupPayload.services) {
      console.log(svc.url);
    }
    return;
  }

  console.log('');
  console.log(`Cmnty Tunnel aktif (id ${entryId}, PID ${child.pid}).`);
  console.log('Layanan tetap berjalan setelah sesi terminal atau SSH ditutup.');
  console.log('');
  for (const svc of startupPayload.services) {
    console.log(`  ${svc.localOrigin}  ->  ${svc.url}`);
    if (svc.fallbackUrl && svc.fallbackUrl !== svc.url) {
      console.log(`  ${' '.repeat(svc.localOrigin.length)}      (Alternate: ${svc.fallbackUrl})`);
    }
  }
  console.log('');
  console.log(`Log file : ${logFile}`);
  console.log(`List     : cmnty list`);
  console.log(`Logs     : cmnty logs ${entryId}`);
  console.log(`Stop     : cmnty stop ${entryId}`);
  console.log('');
}

async function handleStartCommand(
  targetArg: string | undefined,
  opts: {
    hasUrlFlags: boolean;
    verbose: boolean;
  }
): Promise<void> {
  if (opts.hasUrlFlags) {
    console.error(
      'Error: Perintah "cmnty start" hanya untuk mengaktifkan kembali tunnel yang dinonaktifkan melalui "cmnty stop". Gunakan "cmnty tunnel --url <url>" untuk membuat tunnel baru.'
    );
    process.exit(1);
  }

  const entries = readDaemonEntries();
  const stoppedEntries = entries.filter((e) => e.status === 'stopped');

  if (!targetArg) {
    console.error('Usage: cmnty start <id|pid|nama|all>');
    if (stoppedEntries.length > 0) {
      console.error('Tunnel nonaktif yang tersedia:');
      for (const entry of stoppedEntries) {
        const label = entry.name ? ` (${entry.name})` : '';
        console.error(`  - id ${entry.id}${label}: ${entry.localOrigins.join(', ')}`);
      }
    }
    process.exit(1);
  }

  const targets =
    targetArg === 'all'
      ? stoppedEntries
      : stoppedEntries.filter((e) => matchesEntry(e, targetArg));

  if (targets.length === 0) {
    const alreadyRunning = entries.find(
      (e) => e.status === 'running' && matchesEntry(e, targetArg)
    );
    if (alreadyRunning) {
      console.error(`Tunnel "${targetArg}" sudah dalam status aktif (PID ${alreadyRunning.pid}).`);
    } else {
      console.error(`Tidak ditemukan tunnel nonaktif dengan penanda "${targetArg}".`);
    }
    process.exit(1);
  }

  for (const entry of targets) {
    await launchDaemonParent(
      entry.localOrigins.map((localOrigin) => ({ localOrigin })),
      {
        entryId: entry.id,
        edgeUrl: entry.edgeUrl,
        domain: entry.domain,
        token: entry.token,
        name: entry.name,
        noTlsVerify: Boolean(entry.noTlsVerify),
        verbose: opts.verbose,
      }
    );
  }
}

async function runTunnelWorkers(
  targets: TunnelServiceTarget[],
  opts: {
    edgeUrl: string;
    domain?: string;
    token?: string;
    name?: string;
    noTlsVerify: boolean;
    verbose: boolean;
    isDaemonWorker: boolean;
  }
): Promise<void> {
  const statusFile = process.env.CMNTY_DAEMON_STATUS_FILE;
  const logFile = process.env.CMNTY_DAEMON_LOG_FILE || '';
  const runId = process.env.CMNTY_DAEMON_RUN_ID || String(process.pid);
  const entryId =
    process.env.CMNTY_DAEMON_ENTRY_ID || allocateNextEntryId(readDaemonEntries());

  if (opts.isDaemonWorker) {
    process.on('SIGHUP', () => {
      // Ignore terminal hangup in daemon mode
    });
    process.on('SIGINT', () => {
      // Ignore Ctrl+C in daemon mode; stop with "cmnty stop"
    });
  }

  const clients: Array<{ target: TunnelServiceTarget; client: CmntyTunnelClient }> = [];
  const multiPrefix = targets.length > 1;

  for (const target of targets) {
    const tag = multiPrefix ? `[${target.localOrigin}] ` : '';
    if (opts.verbose) {
      logLine('INF', `${tag}Initializing tunnel for origin ${target.localOrigin}`);
      logLine('INF', `${tag}Connecting to server ${opts.edgeUrl}`);
    }

    const client = new CmntyTunnelClient({
      localUrl: target.localOrigin,
      edgeUrl: opts.edgeUrl,
      domain: opts.domain,
      token: opts.token,
      rejectUnauthorizedLocal: !opts.noTlsVerify,
      reconnect: true,
    });

    client.on('ready', (info: TunnelRegisteredInfo) => {
      if (opts.verbose) {
        printServiceBanner(info, target.localOrigin);
        logLine('INF', `${tag}Tunnel session established. Forwarding requests.`);
      } else if (!opts.isDaemonWorker) {
        console.log(info.url);
      } else {
        logLine('INF', `${tag}${info.url}`);
      }
    });

    if (opts.verbose) {
      client.on('request', (entry: TunnelAccessLog) => {
        logLine(
          'INF',
          `${tag}${entry.statusCode} | ${entry.method.padEnd(6)} | ${entry.path} (${entry.durationMs}ms)`
        );
      });

      client.on('reconnecting', ({ attempt, delayMs }: { attempt: number; delayMs: number }) => {
        logLine('WRN', `${tag}Connection interrupted. Reconnecting (attempt ${attempt}) in ${delayMs}ms.`);
      });

      client.on('error', (err: Error) => {
        logLine('ERR', `${tag}${err.message}`);
      });
    } else {
      client.on('error', () => {
        // Suppress non-fatal transport noise in default URL-only mode
      });
    }

    clients.push({ target, client });
  }

  let registeredInfos: TunnelRegisteredInfo[];
  try {
    registeredInfos = await Promise.all(clients.map(({ client }) => client.connect()));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (statusFile) {
      fs.writeFileSync(statusFile, JSON.stringify({ ok: false, error: message }), 'utf8');
    }
    await Promise.allSettled(clients.map(({ client }) => client.close()));
    throw err;
  }

  const services: DaemonServiceRecord[] = registeredInfos.map((info, idx) => ({
    localOrigin: targets[idx].localOrigin,
    url: info.url,
    fallbackUrl: info.fallbackUrl,
    slug: info.slug,
    tunnelId: info.tunnelId,
  }));

  if (opts.isDaemonWorker) {
    upsertDaemonEntry({
      id: entryId,
      pid: process.pid,
      status: 'running',
      runId,
      name: opts.name,
      edgeUrl: opts.edgeUrl,
      domain: opts.domain,
      token: opts.token,
      noTlsVerify: opts.noTlsVerify,
      localOrigins: targets.map((t) => t.localOrigin),
      startedAt: new Date().toISOString(),
      logFile,
      services,
    });

    if (statusFile) {
      fs.writeFileSync(statusFile, JSON.stringify({ ok: true, services }), 'utf8');
    }
  }

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    if (opts.verbose) {
      logLine('INF', 'Closing tunnel session(s).');
    }
    if (opts.isDaemonWorker) {
      markEntryStoppedByPid(process.pid);
    }
    await Promise.allSettled(clients.map(({ client }) => client.close()));
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown());
  if (!opts.isDaemonWorker) {
    process.on('SIGINT', () => void shutdown());
  }
}

async function main() {
  const parsed = parseCliArgs(process.argv);

  if (parsed.hasCustomSlugAttempt) {
    console.error(
      'Error: Parameter slug kustom (-s, --subdomain, --slug) tidak didukung. Seluruh sesi menggunakan slug acak secara otomatis.'
    );
    process.exit(1);
  }

  if (parsed.version) {
    console.log(`Cmnty Tunnel CLI v${CLI_VERSION}`);
    process.exit(0);
  }

  if (parsed.help) {
    printHelp();
    process.exit(0);
  }

  if (parsed.command === 'list' || parsed.command === 'ps' || parsed.command === 'status') {
    handleListCommand();
    return;
  }

  if (parsed.command === 'logs') {
    handleLogsCommand(parsed.positionals[0], parsed.lines ?? 40);
    return;
  }

  if (parsed.command === 'stop') {
    handleStopCommand(parsed.positionals[0]);
    return;
  }

  if (parsed.command === 'remove' || parsed.command === 'rm') {
    handleRemoveCommand(parsed.positionals[0]);
    return;
  }

  if (parsed.command === 'start') {
    await handleStartCommand(parsed.positionals[0], {
      hasUrlFlags: parsed.urls.length > 0,
      verbose: parsed.verbose,
    });
    return;
  }

  if (parsed.command !== 'tunnel' && parsed.command !== 'cmntytunnel') {
    console.error(`Unknown command: ${parsed.command}. Run "cmnty --help" for usage.`);
    process.exit(1);
  }

  const rawUrls =
    parsed.urls.length > 0
      ? parsed.urls
      : parsed.positionals.length > 0
        ? parsed.positionals
        : process.env.LOCAL_URL
          ? process.env.LOCAL_URL.split(',').map((s) => s.trim()).filter(Boolean)
          : [];

  if (rawUrls.length === 0) {
    printHelp();
    console.error(
      'Error: --url is required (example: cmnty tunnel --url http://localhost:3200 --url http://localhost:8080).'
    );
    process.exit(1);
  }

  const targets = resolveServiceTargets(rawUrls);

  const edgeUrl =
    parsed.edge ||
    process.env.CMNTY_TUNNEL_EDGE_URL ||
    process.env.TUNNEL_EDGE_URL ||
    'ws://127.0.0.1:3000/_tunnel/connect';

  const domain =
    parsed.domain ||
    process.env.CMNTY_TUNNEL_DOMAIN ||
    process.env.TUNNEL_DOMAIN ||
    undefined;

  const token =
    parsed.token ||
    process.env.CMNTY_TUNNEL_AUTH_TOKEN ||
    process.env.TUNNEL_AUTH_TOKEN ||
    undefined;

  if (parsed.daemon && !parsed.internalWorker) {
    await launchDaemonParent(targets, {
      edgeUrl,
      domain,
      token,
      name: parsed.name,
      noTlsVerify: parsed.noTlsVerify,
      verbose: parsed.verbose,
    });
    return;
  }

  await runTunnelWorkers(targets, {
    edgeUrl,
    domain,
    token,
    name: parsed.name,
    noTlsVerify: parsed.noTlsVerify,
    verbose: parsed.verbose,
    isDaemonWorker: parsed.internalWorker,
  });
}

main().catch((err) => {
  console.error('Cmnty Tunnel exited with error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
