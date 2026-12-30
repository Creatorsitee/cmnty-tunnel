export default function App() {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://127.0.0.1:3000';
  const hostname =
    typeof window !== 'undefined' && window.location?.hostname
      ? window.location.hostname
      : 'localhost';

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

        <section className="mt-8">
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
          </div>
        </section>
      </div>
    </main>
  );
}
