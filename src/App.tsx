interface CommandToken {
  text: string;
  tone?: 'cmd' | 'flag' | 'arg' | 'muted';
}

interface CommandLine {
  prompt?: boolean;
  tokens: CommandToken[];
}

interface CommandSection {
  id: string;
  title: string;
  description: string;
  note?: string;
  label: string;
  lines: CommandLine[];
}

function TokenLine({ line }: { line: CommandLine }) {
  return (
    <div className="whitespace-pre">
      {line.prompt !== false && (
        <span className="select-none text-[#98A2B3]" aria-hidden="true">
          ${' '}
        </span>
      )}
      {line.tokens.map((tok, idx) => {
        const toneClass =
          tok.tone === 'cmd'
            ? 'font-medium text-[#0B0F19]'
            : tok.tone === 'flag'
              ? 'text-[#1D4ED8]'
              : tok.tone === 'muted'
                ? 'text-[#667085]'
                : 'text-[#344054]';
        return (
          <span key={idx} className={toneClass}>
            {tok.text}
          </span>
        );
      })}
    </div>
  );
}

function LightCodePanel({ label, lines }: { label: string; lines: CommandLine[] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-[#E4E7EC] bg-[#F8FAFC]">
      <div className="flex items-center justify-between border-b border-[#E4E7EC] bg-[#FFFFFF] px-4 py-2">
        <span className="text-xs font-medium text-[#475467]">{label}</span>
      </div>
      <pre className="overflow-x-auto px-5 py-4 text-[13px] leading-6 text-[#0B0F19]">
        <code>
          {lines.map((line, i) => (
            <TokenLine key={i} line={line} />
          ))}
        </code>
      </pre>
    </div>
  );
}

function ArchitectureDiagram({ hostname }: { hostname: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-[#E4E7EC] bg-[#F8FAFC] p-5 sm:p-7">
      <div className="overflow-x-auto">
          <svg
          viewBox="0 0 850 132"
          className="h-auto w-full min-w-[660px]"
          role="img"
          aria-label="Diagram alur penerusan trafik dari server lokal menuju domain wildcard HTTPS publik melalui server Cmnty Tunnel"
        >
          {/* Connection Lines */}
          <line x1="186" y1="66" x2="294" y2="66" stroke="#1D4ED8" strokeWidth="1.5" />
          <polygon points="294,62 303,66 294,70" fill="#1D4ED8" />

          <line x1="487" y1="66" x2="578" y2="66" stroke="#1D4ED8" strokeWidth="1.5" />
          <polygon points="578,62 587,66 578,70" fill="#1D4ED8" />

          {/* Connector Labels */}
          <text
            x="240"
            y="53"
            textAnchor="middle"
            fill="#475467"
            fontSize="11"
            fontFamily="JetBrains Mono, ui-monospace, monospace"
          >
            WebSocket TLS
          </text>
          <text
            x="533"
            y="53"
            textAnchor="middle"
            fill="#475467"
            fontSize="11"
            fontFamily="JetBrains Mono, ui-monospace, monospace"
          >
            HTTPS
          </text>

          {/* Node 1: Local Origin */}
          <rect
            x="6"
            y="22"
            width="180"
            height="88"
            rx="10"
            fill="#FFFFFF"
            stroke="#D0D5DD"
            strokeWidth="1"
          />
          <text
            x="24"
            y="50"
            fill="#667085"
            fontSize="11"
            fontWeight="500"
            fontFamily="Manrope, ui-sans-serif, sans-serif"
          >
            Origin Lokal
          </text>
          <text
            x="24"
            y="74"
            fill="#0B0F19"
            fontSize="13"
            fontWeight="600"
            fontFamily="JetBrains Mono, ui-monospace, monospace"
          >
            127.0.0.1:3200
          </text>
          <text
            x="24"
            y="94"
            fill="#475467"
            fontSize="11"
            fontFamily="Manrope, ui-sans-serif, sans-serif"
          >
            HTTP / HTTPS / WS
          </text>

          {/* Node 2: Tunnel Server */}
          <rect
            x="307"
            y="22"
            width="180"
            height="88"
            rx="10"
            fill="#0B1020"
            stroke="#0B1020"
            strokeWidth="1"
          />
          <text
            x="325"
            y="50"
            fill="#98A2B3"
            fontSize="11"
            fontWeight="500"
            fontFamily="Manrope, ui-sans-serif, sans-serif"
          >
            Server Tunnel
          </text>
          <text
            x="325"
            y="74"
            fill="#FFFFFF"
            fontSize="13"
            fontWeight="600"
            fontFamily="JetBrains Mono, ui-monospace, monospace"
          >
            {hostname.length > 18 ? `${hostname.slice(0, 17)}…` : hostname}
          </text>
          <text
            x="325"
            y="94"
            fill="#CBD5E1"
            fontSize="11"
            fontFamily="Manrope, ui-sans-serif, sans-serif"
          >
            Wildcard *.{hostname}
          </text>

          {/* Node 3: Public Endpoint */}
          <rect
            x="592"
            y="22"
            width="252"
            height="88"
            rx="10"
            fill="#FFFFFF"
            stroke="#1D4ED8"
            strokeWidth="1.25"
          />
          <text
            x="610"
            y="50"
            fill="#1D4ED8"
            fontSize="11"
            fontWeight="600"
            fontFamily="Manrope, ui-sans-serif, sans-serif"
          >
            Domain Wildcard
          </text>
          <text
            x="610"
            y="74"
            fill="#0B0F19"
            fontSize="12.5"
            fontWeight="600"
            fontFamily="JetBrains Mono, ui-monospace, monospace"
          >
            *.{hostname}
          </text>
          <text
            x="610"
            y="94"
            fill="#475467"
            fontSize="10.5"
            fontFamily="JetBrains Mono, ui-monospace, monospace"
          >
            amber-crest-meadow.{hostname}
          </text>
        </svg>
      </div>
    </div>
  );
}

export default function App() {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://127.0.0.1:3000';
  const hostname =
    typeof window !== 'undefined' && window.location?.hostname
      ? window.location.hostname
      : 'localhost';
  const displayDomain =
    hostname &&
    hostname !== 'localhost' &&
    !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) &&
    !hostname.endsWith('.run.app')
      ? hostname
      : 'cmnty.web.id';

  const commandSections: CommandSection[] = [
    {
      id: 'membuat-tunnel',
      title: 'Membuat Tunnel Baru',
      description:
        'Membuka tunnel baru untuk layanan lokal dan tetap berjalan di latar belakang meskipun terminal atau koneksi SSH ditutup.',
      note: 'Secara bawaan, terminal hanya menampilkan URL publik yang diberikan tanpa log permintaan HTTP.',
      label: 'Membuat sesi tunnel',
      lines: [
        {
          tokens: [
            { text: 'cmnty tunnel ', tone: 'cmd' },
            { text: '--url ', tone: 'flag' },
            { text: 'http://localhost:8080', tone: 'arg' },
          ],
        },
        {
          tokens: [
            { text: 'cmnty tunnel ', tone: 'cmd' },
            { text: '--port ', tone: 'flag' },
            { text: '3200 ', tone: 'arg' },
            { text: '--name ', tone: 'flag' },
            { text: 'layanan-web', tone: 'arg' },
          ],
        },
      ],
    },
    {
      id: 'multi-layanan',
      title: 'Multi-Layanan HTTP',
      description: `Meneruskan beberapa origin lokal dalam satu perintah. Setiap layanan otomatis memperoleh subdomain wildcard tersendiri, misalnya https://amber-crest-meadow.${displayDomain}.`,
      label: 'Beberapa origin sekaligus',
      lines: [
        {
          tokens: [
            { text: 'cmnty tunnel ', tone: 'cmd' },
            { text: '--url ', tone: 'flag' },
            { text: 'http://127.0.0.1:3200 ', tone: 'arg' },
            { text: '--url ', tone: 'flag' },
            { text: 'http://127.0.0.1:8080', tone: 'arg' },
          ],
        },
        {
          tokens: [
            { text: 'cmnty tunnel ', tone: 'cmd' },
            { text: '--url ', tone: 'flag' },
            { text: '3200,5173,8080 ', tone: 'arg' },
            { text: '--name ', tone: 'flag' },
            { text: 'kumpulan-layanan', tone: 'arg' },
          ],
        },
      ],
    },
    {
      id: 'kontrol-sesi',
      title: 'Menonaktifkan dan Mengaktifkan Kembali',
      description:
        'Gunakan cmnty stop untuk menonaktifkan tunnel yang sedang berjalan. Gunakan cmnty start untuk mengaktifkan kembali tunnel yang sebelumnya dinonaktifkan.',
      note: 'Perintah cmnty start hanya menerima penanda id, PID, nama, atau all dari riwayat tunnel nonaktif.',
      label: 'Siklus aktif dan nonaktif',
      lines: [
        {
          tokens: [
            { text: 'cmnty stop ', tone: 'cmd' },
            { text: '<id|pid|nama|all>', tone: 'arg' },
          ],
        },
        {
          tokens: [
            { text: 'cmnty start ', tone: 'cmd' },
            { text: '<id|pid|nama|all>', tone: 'arg' },
          ],
        },
      ],
    },
    {
      id: 'manajemen-proses',
      title: 'Manajemen Proses',
      description:
        'Meninjau daftar tunnel aktif maupun nonaktif, membaca log sesi, menghapus riwayat yang tidak lagi digunakan, dan melihat versi CLI.',
      label: 'Pemantauan dan pemeliharaan',
      lines: [
        { tokens: [{ text: 'cmnty list', tone: 'cmd' }] },
        {
          tokens: [
            { text: 'cmnty logs ', tone: 'cmd' },
            { text: '[id|pid|nama] ', tone: 'arg' },
            { text: '-n ', tone: 'flag' },
            { text: '100', tone: 'arg' },
          ],
        },
        {
          tokens: [
            { text: 'cmnty remove ', tone: 'cmd' },
            { text: '<id|pid|nama|all>', tone: 'arg' },
          ],
        },
        { tokens: [{ text: 'cmnty version', tone: 'cmd' }] },
        {
          tokens: [
            { text: 'cmnty ', tone: 'cmd' },
            { text: '--help', tone: 'flag' },
          ],
        },
      ],
    },
    {
      id: 'log-aktivitas',
      title: 'Log Aktivitas',
      description:
        'Apabila diperlukan pemantauan koneksi dan lalu lintas HTTP secara langsung di terminal, sertakan parameter --verbose saat menjalankan tunnel.',
      label: 'Menampilkan log terperinci',
      lines: [
        {
          tokens: [
            { text: 'cmnty tunnel ', tone: 'cmd' },
            { text: '--url ', tone: 'flag' },
            { text: 'http://localhost:8080 ', tone: 'arg' },
            { text: '--verbose', tone: 'flag' },
          ],
        },
      ],
    },
  ];

  const cliFlags = [
    {
      flag: '-u, --url <url>',
      scope: 'Tunnel',
      desc: 'Alamat origin lokal atau nomor port. Mendukung pengulangan parameter maupun pemisahan dengan koma.',
    },
    {
      flag: '-p, --port <port>',
      scope: 'Tunnel',
      desc: 'Alias untuk --url apabila hanya mencantumkan nomor port lokal.',
    },
    {
      flag: '--name <label>',
      scope: 'Tunnel',
      desc: 'Label identifikasi sesi untuk perintah list, stop, start, logs, dan remove.',
    },
    {
      flag: '--domain <domain>',
      scope: 'Koneksi',
      desc: 'Menentukan domain tujuan apabila server mengelola lebih dari satu domain.',
    },
    {
      flag: '--edge <ws-url>',
      scope: 'Koneksi',
      desc: 'Menentukan alamat WebSocket server tujuan secara eksplisit.',
    },
    {
      flag: '--token <secret>',
      scope: 'Akses',
      desc: 'Token autentikasi apabila server menerapkan pembatasan akses.',
    },
    {
      flag: '--no-tls-verify',
      scope: 'Akses',
      desc: 'Menonaktifkan verifikasi sertifikat TLS untuk origin HTTPS lokal.',
    },
    {
      flag: '-V, --verbose',
      scope: 'Output',
      desc: 'Menampilkan log status koneksi dan permintaan HTTP pada terminal.',
    },
    {
      flag: '-n, --lines <jumlah>',
      scope: 'Log',
      desc: 'Jumlah baris terakhir pada perintah cmnty logs (nilai bawaan: 40).',
    },
    {
      flag: '-v, --version',
      scope: 'Umum',
      desc: 'Menampilkan versi Cmnty Tunnel CLI yang terpasang.',
    },
    {
      flag: '-h, --help',
      scope: 'Umum',
      desc: 'Menampilkan dokumentasi perintah dan daftar parameter CLI.',
    },
  ];

  const keyCapabilities = [
    {
      title: 'Berjalan Persisten',
      desc: 'Sesi tunnel tetap aktif di latar belakang setelah jendela terminal ditutup atau koneksi SSH terputus.',
    },
    {
      title: 'Multi-Layanan HTTP',
      desc: 'Satu perintah dapat meneruskan beberapa port lokal sekaligus dengan alamat domain wildcard publik terpisah.',
    },
  ];

  return (
    <div className="min-h-screen bg-[#FFFFFF] text-[#0B0F19]">
      {/* Top Bar Contract: 3 zones (Brand Wordmark — 4 Single-line Links — 1 Primary Action) */}
      <header className="sticky top-0 z-20 border-b border-[#E4E7EC] bg-[#FFFFFF]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-8 px-6 lg:px-10">
          <a
            href="#ringkasan"
            className="whitespace-nowrap shrink-0 text-[15px] font-bold tracking-[-0.02em] text-[#0B0F19]"
          >
            Cmnty Tunnel
          </a>

          <nav
            aria-label="Navigasi dokumentasi"
            className="hidden items-center gap-7 text-sm font-medium text-[#475467] md:flex"
          >
            <a
              href="#instalasi"
              className="whitespace-nowrap shrink-0 transition-colors duration-150 hover:text-[#0B0F19]"
            >
              Instalasi
            </a>
            <a
              href="#alur"
              className="whitespace-nowrap shrink-0 transition-colors duration-150 hover:text-[#0B0F19]"
            >
              Alur Kerja
            </a>
            <a
              href="#perintah"
              className="whitespace-nowrap shrink-0 transition-colors duration-150 hover:text-[#0B0F19]"
            >
              Perintah
            </a>
            <a
              href="#parameter"
              className="whitespace-nowrap shrink-0 transition-colors duration-150 hover:text-[#0B0F19]"
            >
              Parameter
            </a>
          </nav>

          <a
            href="/_tunnel/install.sh"
            className="whitespace-nowrap shrink-0 rounded-lg bg-[#0B0F19] px-4 py-2 text-xs font-semibold text-[#FFFFFF] transition-colors duration-150 hover:bg-[#1D2939] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            Skrip Instalasi
          </a>
        </div>
      </header>

      {/* Hero Section */}
      <section id="ringkasan" className="border-b border-[#E4E7EC]">
        <div className="mx-auto max-w-7xl px-6 py-14 lg:px-10 lg:py-20">
          <div className="min-w-0 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#475467]">
              <span>{displayDomain}</span>
              <span aria-hidden="true">·</span>
              <span>Dokumentasi CLI</span>
              <span aria-hidden="true">·</span>
              <span>HTTP, HTTPS &amp; WebSocket</span>
            </div>

            <h1 className="mt-4 text-[clamp(2rem,3.6vw,3.15rem)] font-bold leading-[1.14] tracking-[-0.02em] text-[#0B0F19] [text-wrap:balance]">
              Penerusan layanan lokal ke URL HTTPS publik.
            </h1>

            <p className="mt-5 max-w-2xl text-[15px] leading-relaxed text-[#475467] sm:text-base">
              Cmnty Tunnel menghubungkan aplikasi pada perangkat lokal atau server privat ke
              subdomain wildcard otomatis (contoh:{' '}
              <code className="font-medium text-[#0B0F19]">
                amber-crest-meadow.{displayDomain}
              </code>
              ). Pengelolaan seluruh sesi dilakukan secara ringkas melalui antarmuka baris
              perintah (CLI).
            </p>

            <div className="mt-7 max-w-2xl overflow-hidden rounded-xl border border-[#E4E7EC] bg-[#F8FAFC]">
              <pre className="overflow-x-auto px-4 py-3.5 text-[13px] leading-5 text-[#0B0F19]">
                <code>
                  <span className="select-none text-[#98A2B3]" aria-hidden="true">
                    ${' '}
                  </span>
                  <span className="font-medium text-[#0B0F19]">curl</span>{' '}
                  <span className="text-[#1D4ED8]">-fsSL</span>{' '}
                  <span className="text-[#344054]">{origin}/_tunnel/install.sh</span>{' '}
                  <span className="text-[#667085]">|</span>{' '}
                  <span className="font-medium text-[#0B0F19]">bash</span>
                </code>
              </pre>
            </div>

            <p className="mt-3 text-xs text-[#667085]">
              Halaman ini bersifat statis. Seluruh operasi pembuatan dan pengelolaan tunnel
              dijalankan melalui perintah <code className="font-medium text-[#344054]">cmnty</code>.
            </p>
          </div>
        </div>
      </section>

      {/* Main Two-Column Documentation Body */}
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-12 px-6 py-14 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-16 lg:px-10 lg:py-20">
        {/* Sticky Documentation Outline */}
        <aside className="hidden lg:block">
          <div className="sticky top-24">
            <p className="text-xs font-semibold text-[#0B0F19]">Daftar Isi</p>
            <nav aria-label="Daftar isi halaman" className="mt-4 space-y-2.5 text-sm">
              <a
                href="#instalasi"
                className="block text-[#475467] transition-colors duration-150 hover:text-[#0B0F19]"
              >
                Instalasi CLI
              </a>
              <a
                href="#alur"
                className="block text-[#475467] transition-colors duration-150 hover:text-[#0B0F19]"
              >
                Alur Kerja
              </a>
              <a
                href="#perintah"
                className="block text-[#475467] transition-colors duration-150 hover:text-[#0B0F19]"
              >
                Perintah Utama
              </a>
              <a
                href="#parameter"
                className="block text-[#475467] transition-colors duration-150 hover:text-[#0B0F19]"
              >
                Referensi Parameter
              </a>
            </nav>
          </div>
        </aside>

        {/* Primary Static Content Column */}
        <main className="min-w-0 max-w-4xl space-y-20">
          {/* Section 1: Installation */}
          <section id="instalasi" className="scroll-mt-24">
            <h2 className="text-2xl font-bold tracking-[-0.02em] text-[#0B0F19]">
              Instalasi CLI
            </h2>
            <p className="mt-2.5 max-w-2xl text-[15px] leading-relaxed text-[#475467]">
              Skrip instalasi memasang perintah{' '}
              <code className="font-medium text-[#0B0F19]">cmnty</code> dan{' '}
              <code className="font-medium text-[#0B0F19]">cmntytunnel</code> secara global pada
              sistem Anda serta menyiapkan koneksi bawaan ke{' '}
              <code className="font-medium text-[#0B0F19]">{displayDomain}</code>.
            </p>

            <div className="mt-6 space-y-5">
              <LightCodePanel
                label="Langkah 1 — Pasang Cmnty Tunnel CLI"
                lines={[
                  {
                    tokens: [
                      { text: 'curl ', tone: 'cmd' },
                      { text: '-fsSL ', tone: 'flag' },
                      { text: `${origin}/_tunnel/install.sh `, tone: 'arg' },
                      { text: '| ', tone: 'muted' },
                      { text: 'bash', tone: 'cmd' },
                    ],
                  },
                ]}
              />

              <LightCodePanel
                label="Langkah 2 — Periksa hasil pemasangan"
                lines={[
                  { tokens: [{ text: 'cmnty version', tone: 'cmd' }] },
                  {
                    tokens: [
                      { text: 'cmnty ', tone: 'cmd' },
                      { text: '--help', tone: 'flag' },
                    ],
                  },
                ]}
              />
            </div>
          </section>

          {/* Section 2: Architecture / How It Works */}
          <section id="alur" className="scroll-mt-24 border-t border-[#E4E7EC] pt-14">
            <h2 className="text-2xl font-bold tracking-[-0.02em] text-[#0B0F19]">Alur Kerja</h2>
            <p className="mt-2.5 max-w-2xl text-[15px] leading-relaxed text-[#475467]">
              Klien CLI membuka koneksi WebSocket terenkripsi ke server. Setiap sesi diprioritaskan
              memperoleh domain wildcard{' '}
              <code className="font-medium text-[#0B0F19]">*.{displayDomain}</code> (contoh:{' '}
              <code className="font-medium text-[#0B0F19]">
                amber-crest-meadow.{displayDomain}
              </code>
              ) dan trafik HTTPS diteruskan ke origin lokal tanpa membuka port pada router atau
              firewall.
            </p>

            <div className="mt-6">
              <ArchitectureDiagram hostname={displayDomain} />
            </div>

            <div className="mt-8 grid gap-8 sm:grid-cols-2">
              {keyCapabilities.map((item) => (
                <div key={item.title} className="border-t border-[#E4E7EC] pt-4">
                  <h3 className="text-sm font-semibold text-[#0B0F19]">{item.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#475467]">{item.desc}</p>
                </div>
              ))}
            </div>
          </section>

          {/* Section 3: Core Commands */}
          <section id="perintah" className="scroll-mt-24 border-t border-[#E4E7EC] pt-14">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
              <h2 className="text-2xl font-bold tracking-[-0.02em] text-[#0B0F19]">
                Perintah Utama
              </h2>
              <span className="text-xs text-[#667085]">
                Otomatis menerbitkan domain wildcard *.{displayDomain}
              </span>
            </div>

            <div className="mt-8 divide-y divide-[#E4E7EC] border-t border-[#E4E7EC]">
              {commandSections.map((item) => (
                <div key={item.id} className="py-8 first:pt-8 last:pb-0">
                  <h3 className="text-base font-semibold tracking-[-0.01em] text-[#0B0F19]">
                    {item.title}
                  </h3>
                  <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-[#475467]">
                    {item.description}
                  </p>
                  <div className="mt-4">
                    <LightCodePanel label={item.label} lines={item.lines} />
                  </div>
                  {item.note && (
                    <p className="mt-2.5 text-xs leading-relaxed text-[#667085]">{item.note}</p>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Section 4: Parameter Reference Table */}
          <section id="parameter" className="scroll-mt-24 border-t border-[#E4E7EC] pt-14">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
              <h2 className="text-2xl font-bold tracking-[-0.02em] text-[#0B0F19]">
                Referensi Parameter
              </h2>
              <span className="text-xs text-[#667085]">
                Daftar opsi pada perintah <code className="text-[#344054]">cmnty</code>
              </span>
            </div>

            <div className="mt-6 overflow-hidden rounded-xl border border-[#E4E7EC]">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[540px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#E4E7EC] bg-[#F8FAFC]">
                      <th className="px-5 py-3 text-xs font-semibold text-[#475467]">Parameter</th>
                      <th className="px-5 py-3 text-xs font-semibold text-[#475467]">Kategori</th>
                      <th className="px-5 py-3 text-xs font-semibold text-[#475467]">Keterangan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E4E7EC] bg-[#FFFFFF]">
                    {cliFlags.map((row) => (
                      <tr
                        key={row.flag}
                        className="transition-colors duration-150 hover:bg-[#F8FAFC]"
                      >
                        <td className="whitespace-nowrap px-5 py-3.5 align-top">
                          <code className="text-[12.5px] font-medium text-[#1D4ED8]">
                            {row.flag}
                          </code>
                        </td>
                        <td className="whitespace-nowrap px-5 py-3.5 align-top text-xs font-medium text-[#667085]">
                          {row.scope}
                        </td>
                        <td className="px-5 py-3.5 align-top text-sm leading-relaxed text-[#475467]">
                          {row.desc}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </main>
      </div>

      {/* Quiet Footer */}
      <footer className="border-t border-[#E4E7EC] bg-[#F8FAFC]">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-6 py-8 text-xs text-[#667085] sm:flex-row sm:items-center sm:justify-between lg:px-10">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[#0B0F19]">Cmnty Tunnel</span>
            <span aria-hidden="true">·</span>
            <span>{displayDomain}</span>
          </div>
          <a
            href="/_tunnel/install.sh"
            className="font-medium text-[#475467] transition-colors duration-150 hover:text-[#0B0F19]"
          >
            Skrip Instalasi CLI
          </a>
        </div>
      </footer>
    </div>
  );
}
