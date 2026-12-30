export default function App() {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://127.0.0.1:3000';
  const hostname =
    typeof window !== 'undefined' && window.location?.hostname
      ? window.location.hostname
      : 'localhost';
  const isCustomEdge =
    hostname !== 'localhost' &&
    hostname !== '127.0.0.1' &&
    !hostname.endsWith('.run.app');
  const sampleTunnelUrl = isCustomEdge
    ? `https://amber-river-pulse.${hostname}`
    : `${origin}/t/amber-river-pulse/`;

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-3xl px-6 py-12 sm:py-16">
        <header className="border-b border-slate-200 pb-6">
          <p className="text-sm font-medium text-slate-500">
            Cmnty Tunnel Gateway · {hostname}
          </p>
          <h1 className="mt-2.5 text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">
            Cmnty Tunnel
          </h1>
          <p className="mt-3 max-w-2xl text-base leading-relaxed text-slate-600">
            Layanan gateway tunnel untuk mengekspos server web lokal ke HTTPS publik secara
            otomatis dan real-time. Halaman ini bersifat statis; seluruh koneksi dikelola melalui
            CLI dan Edge Relay.
          </p>
        </header>

        <section className="mt-8 space-y-7">
          <div>
            <h2 className="text-lg font-semibold text-slate-950">
              Instalasi dan Penggunaan
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Pasang CLI pada terminal lokal (tanpa memerlukan{' '}
              <code className="text-slate-800">npm</code> atau{' '}
              <code className="text-slate-800">npx</code>), kemudian arahkan tunnel ke port
              aplikasi lokal Anda:
            </p>
            <pre className="mt-3 whitespace-pre-wrap break-all rounded-lg border border-slate-200 bg-slate-950 p-4 text-xs leading-6 text-slate-100">
              <code>{`curl -fsSL ${origin}/_tunnel/install.sh | bash\ncmnty tunnel --url http://localhost:8080`}</code>
            </pre>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              CLI akan menyediakan URL HTTPS publik secara otomatis, misalnya{' '}
              <code className="break-all text-slate-800">{sampleTunnelUrl}</code>.
            </p>
          </div>

          <div className="border-t border-slate-200 pt-8">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
              Endpoint Gateway
            </h2>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                <dt className="font-mono text-xs font-medium text-slate-900">
                  WS /_tunnel/connect
                </dt>
                <dd className="mt-1 text-xs text-slate-600">
                  Endpoint registrasi dan multiplexing HTTP/WebSocket untuk koneksi CLI.
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                <dt className="font-mono text-xs font-medium text-slate-900">
                  GET /_tunnel/install.sh
                </dt>
                <dd className="mt-1 text-xs text-slate-600">
                  Skrip instalasi Linux untuk memasang perintah cmnty secara mandiri.
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                <dt className="font-mono text-xs font-medium text-slate-900">
                  ANY /t/:slug/*
                </dt>
                <dd className="mt-1 text-xs text-slate-600">
                  Penerusan trafik tunnel termasuk aset statis, API, redirect, dan WebSocket.
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                <dt className="font-mono text-xs font-medium text-slate-900">
                  GET /_tunnel/health
                </dt>
                <dd className="mt-1 text-xs text-slate-600">
                  Pemeriksaan kesiapan layanan gateway dan jumlah tunnel aktif.
                </dd>
              </div>
            </dl>
          </div>
        </section>
      </div>
    </main>
  );
}
