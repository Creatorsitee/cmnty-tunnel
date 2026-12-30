# Cmnty Tunnel

**Cmnty Tunnel** adalah sistem tunnel mandiri (*self-hosted*) untuk mengekspos aplikasi web lokal (HTTP, HTTPS lokal, API, aset statis, hingga WebSocket) ke URL HTTPS publik secara real-time melalui satu koneksi keluar (*outbound WebSocket*). Seluruh tunnel otomatis memperoleh nama slug acak yang unik.

Seluruh perintah pada panduan ini menggunakan *path absolut* (`/opt/cmnty-tunnel`) dan blok `cat <<'EOF'` sehingga dapat langsung dijalankan dari direktori mana saja tanpa perlu berpindah direktori (`cd`) atau membuka editor teks manual.

---

## Daftar Isi

1. [Arsitektur & Isolasi Kode](#1-arsitektur--isolasi-kode)
2. [Persiapan & Upload File Project ke VPS](#2-persiapan--upload-file-project-ke-vps)
3. [Instalasi Runtime & Build di VPS](#3-instalasi-runtime--build-di-vps)
4. [Pengaturan DNS & Cloudflare DNS API Token](#4-pengaturan-dns--cloudflare-dns-api-token)
5. [Pembuatan File `.env` dengan `cat`](#5-pembuatan-file-env-dengan-cat)
6. [4 Skenario Hosting di VPS](#6-4-skenario-hosting-di-vps)
   - [Skenario A — Panel Domain Web KmerHosting / Reverse Proxy Tanpa Wildcard (Mode Path `/t/<slug>/`)](#skenario-a--panel-domain-web-kmerhosting--reverse-proxy-tanpa-wildcard-mode-path-tslug)
   - [Skenario B — VPS IP Publik Penuh (Auto-HTTPS Wildcard Langsung `:80/:443`)](#skenario-b--vps-ip-publik-penuh-auto-https-wildcard-langsung-80443)
   - [Skenario C — VPS IP Publik di Belakang Nginx Reverse Proxy + Certbot Wildcard](#skenario-c--vps-ip-publik-di-belakang-nginx-reverse-proxy--certbot-wildcard)
   - [Skenario D — VPS / VM Tanpa IP Publik atau Tanpa Panel Wildcard (via `cloudflared`)](#skenario-d--vps--vm-tanpa-ip-publik-atau-tanpa-panel-wildcard-via-cloudflared)
7. [Menjalankan Permanen di Background (`systemd`)](#7-menjalankan-permanen-di-background-systemd)
8. [Monitoring Admin & Keamanan](#8-monitoring-admin--keamanan)
9. [Panduan Penggunaan CLI (Untuk Pengguna / Client)](#9-panduan-penggunaan-cli-untuk-pengguna--client)
10. [Troubleshooting](#10-troubleshooting)

---

## 1. Arsitektur & Isolasi Kode

| Komponen | Lokasi File | Aksesibilitas | Fungsi |
| :--- | :--- | :--- | :--- |
| **Web Server & Tunnel Edge** | `server.ts`, `src/tunnel/edgeServer.ts`, `src/tunnel/registry.ts` | **Privat Server** | Menangani koneksi agent CLI (`/_tunnel/connect`), proxy HTTP/WS, dan menyajikan halaman root statis. |
| **Auto-TLS / ACME v2** | `src/tunnel/acme.ts`, `src/tunnel/asn1.ts` | **Privat Server** | Penerbitan & pembaruan sertifikat SSL Let's Encrypt (HTTP-01 & DNS-01 wildcard), cache tersimpan di `.tunnel-certs/`. |
| **Edge Standalone CLI** | `cli/edge.ts`, `src/tunnel/standaloneEdge.ts` | **Privat Admin** | Menjalankan server tunnel saja (tanpa frontend HTML) melalui `npm --prefix /opt/cmnty-tunnel run edge`. |
| **Client CLI** | `cli/cmntytunnel.ts`, `src/tunnel/client.ts`, `src/tunnel/protocol.ts` | **Publik (Terbundel)** | Dikeluarkan ke pengguna sebagai `dist/cmntytunnel.cjs` melalui `/_tunnel/cmntytunnel.cjs`. |
| **Halaman Root Statis** | `src/App.tsx`, `index.html` | **Publik (Statis)** | Menampilkan dokumentasi instalasi dan daftar perintah CLI `cmnty`. |

> **Isolasi Keamanan:** Bundel yang diunduh pengguna (`/_tunnel/cmntytunnel.cjs`) hanya mengemas kode klien (`cli/cmntytunnel.ts`). Kode server, registry, ACME, dan sertifikat tidak pernah dimasukkan ke bundel CLI.

---

## 2. Persiapan & Upload File Project ke VPS

Siapkan VPS Linux (Ubuntu 22.04 / 24.04 atau Debian 12 disarankan) dengan akses SSH. Pilih salah satu cara memindahkan file project ke `/opt/cmnty-tunnel`:

### Cara A — Melalui Git / GitHub (Direkomendasikan)
Di terminal SSH VPS, jalankan (tanpa `cd`):
```bash
sudo apt update && sudo apt install -y git curl
sudo mkdir -p /opt/cmnty-tunnel
sudo chown -R "$USER":"$USER" /opt/cmnty-tunnel
git clone https://github.com/Creatorsitee/cmnty-tunnel.git /opt/cmnty-tunnel
```
Perintah update di kemudian hari (tanpa `cd`):
```bash
git -C /opt/cmnty-tunnel pull && npm --prefix /opt/cmnty-tunnel install --legacy-peer-deps && npm --prefix /opt/cmnty-tunnel run build && sudo systemctl restart cmntytunnel
```

### Cara B — Upload File ZIP via `scp` / SFTP
1. Unduh arsip `.zip` project ke komputer lokal Anda.
2. Unggah berkas `.zip` tersebut ke VPS melalui terminal lokal atau aplikasi SFTP (WinSCP, FileZilla, atau Termius):
   ```bash
   scp cmnty-tunnel.zip root@173.212.255.34:/opt/
   ```
3. Di dalam terminal SSH VPS, ekstrak arsip langsung ke `/opt/cmnty-tunnel`:
   ```bash
   sudo apt update && sudo apt install -y unzip curl
   sudo mkdir -p /opt/cmnty-tunnel
   sudo unzip -o /opt/cmnty-tunnel.zip -d /opt/cmnty-tunnel
   ```

> **Catatan:** Jangan mengunggah folder `node_modules/` atau `.tunnel-certs/` dari komputer lokal. Keduanya akan dibuat ulang secara bersih di VPS.

---

## 3. Instalasi Runtime & Build di VPS

Script produksi (`npm start` -> `node server.ts`) memanfaatkan TypeScript native type-stripping pada **Node.js `v22.18+`** (disarankan **Node.js 22 LTS terbaru**).

```bash
# 1. Pasang Node.js 22 LTS di Ubuntu/Debian
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs

# 2. Pastikan versi Node.js >= v22.18.0
node -v
npm -v

# 3. Pasang dependensi & build frontend + bundel CLI client-only
npm --prefix /opt/cmnty-tunnel install --legacy-peer-deps
npm --prefix /opt/cmnty-tunnel run build
```

Hasil build akan berada di `/opt/cmnty-tunnel/dist/`:
- `/opt/cmnty-tunnel/dist/index.html` & `assets/*` (halaman root statis)
- `/opt/cmnty-tunnel/dist/cmntytunnel.cjs` (bundel CLI klien ter-minify berukuran ~60 KB)

---

## 4. Pengaturan DNS & Cloudflare DNS API Token

Bagian ini diperlukan apabila Anda ingin menerbitkan URL subdomain acak otomatis (`https://<slug>.cmnty.web.id` atau `https://<slug>.tunnel.cmnty.web.id`). Apabila tidak menggunakan domain kustom, server tunnel tetap beroperasi dalam mode path (`https://<host>/t/<slug>/`).

### A. Pengaturan Record DNS di Cloudflare

Masuk ke **Cloudflare Dashboard -> pilih domain -> DNS -> Records**:

#### Opsi 1 — Memakai Root Domain (`*.cmnty.web.id`)
| Type | Name | Target / Value | Proxy status |
| :--- | :--- | :--- | :--- |
| `A` | `@` | `173.212.255.34` | **DNS only** (awan abu-abu) |
| `CNAME` | `*` | `cmnty.web.id` | **DNS only** (awan abu-abu) |

#### Opsi 2 — Memakai Subdomain Khusus (`*.tunnel.cmnty.web.id`)
| Type | Name | Target / Value | Proxy status |
| :--- | :--- | :--- | :--- |
| `A` | `tunnel` | `173.212.255.34` | **DNS only** (awan abu-abu) |
| `CNAME` | `*.tunnel` | `tunnel.cmnty.web.id` | **DNS only** (awan abu-abu) |

> **Penting:** Untuk **Panel Domain Web KmerHosting** (Skenario A), **Auto-HTTPS langsung di Node.js** (Skenario B), atau **Nginx + Certbot** (Skenario C), status proxy wajib **DNS only** agar validasi domain/port berjalan normal. Untuk **VPS tanpa IP Publik / wildcard tanpa panel** (Skenario D via `cloudflared`), record DNS dikelola oleh Cloudflare Tunnel (**Proxied**).

### B. Cara Membuat `CLOUDFLARE_DNS_TOKEN`

Let's Encrypt mewajibkan validasi **DNS-01** (membuat TXT record `_acme-challenge` secara otomatis) untuk menerbitkan sertifikat wildcard (`*.cmnty.web.id`):

1. Login ke [Cloudflare Dashboard](https://dash.cloudflare.com/).
2. Klik ikon profil di pojok kanan atas -> **My Profile**.
3. Pilih tab **API Tokens** -> klik **Create Token**.
4. Cari template **Edit zone DNS** -> klik **Use template**.
5. Pastikan pengaturan sebagai berikut:
   - **Token name**: `cmnty-tunnel-acme`
   - **Permissions**: `Zone` | `DNS` | `Edit`
   - **Zone Resources**: `Include` | `Specific zone` | pilih domain Anda (`cmnty.web.id`)
6. Klik **Continue to summary** -> **Create Token**.
7. Salin token yang tampil (hanya ditampilkan satu kali) untuk diisikan pada `CLOUDFLARE_DNS_TOKEN`.

---

## 5. Pembuatan File `.env` dengan `cat`

Untuk **Panel Domain Web KmerHosting** (`cmnty.web.id` -> port `3000`, mode URL `https://cmnty.web.id/t/<slug>/`), jalankan blok `cat` berikut (tanpa `CMNTY_TUNNEL_DOMAIN` agar browser tidak memicu `ERR_SSL_UNRECOGNIZED_NAME_ALERT` pada subdomain acak):

```bash
cat <<'EOF' | sudo tee /opt/cmnty-tunnel/.env >/dev/null
# Wajib untuk mode produksi (memblokir akses ke /src, /cli, /server.ts)
NODE_ENV=production

# Port HTTP/WebSocket internal server Node.js (default: 3000)
PORT=3000

# Matikan Auto-HTTPS Node.js bila HTTPS dikelola panel KmerHosting, Nginx, atau cloudflared
AUTO_HTTPS=false

# Aktifkan hanya jika ingin mewajibkan --token <secret> pada CLI
# dan membuka daftar tunnel aktif di GET /_tunnel/status
# CMNTY_TUNNEL_AUTH_TOKEN=ganti_dengan_string_acak_minimal_32_karakter

# Aktifkan konfigurasi berikut hanya jika menggunakan wildcard *.cmnty.web.id (Skenario B / C / D):
# CMNTY_TUNNEL_DOMAIN=cmnty.web.id
# AUTO_HTTPS=true
# ACME_HTTP_PORT=80
# HTTPS_PORT=443
# ACME_EMAIL=admin@cmnty.web.id
# CLOUDFLARE_DNS_TOKEN=isi_token_dns_cloudflare_anda
# ACME_STAGING=false
EOF
sudo chmod 600 /opt/cmnty-tunnel/.env
```

---

## 6. 4 Skenario Hosting di VPS

### Skenario A — Panel Domain Web KmerHosting / Reverse Proxy Tanpa Wildcard (Mode Path `/t/<slug>/`)

Gunakan skenario ini pada VPS LXC/NAT seperti **KmerHosting** yang menyediakan fitur **Domain web** (IPv4 bersama dengan HTTPS terkelola per domain, tidak meneruskan wildcard `*.cmnty.web.id`):

1. Pastikan `.env` di `/opt/cmnty-tunnel/.env` hanya berisi `NODE_ENV=production`, `PORT=3000`, dan `AUTO_HTTPS=false` (tanpa `CMNTY_TUNNEL_DOMAIN`).
2. Di **Cloudflare DNS (`cmnty.web.id`)**, pastikan terdapat record `A @ -> 173.212.255.34` berstatus **DNS only** (awan abu-abu), dan tidak ada record `A`/`AAAA` lain untuk `@`.
3. Di panel **Domain web** KmerHosting:
   - Masukkan domain **`cmnty.web.id`** -> klik **Periksa DNS**.
   - Isi **Port aplikasi** dengan **`3000`** -> klik **Tambah domain**.
4. Daftarkan service ke `systemd` (Bagian 7), lalu verifikasi:
   ```bash
   curl -s https://cmnty.web.id/_tunnel/health && echo ""
   ```
   Setiap koneksi `cmnty tunnel` akan otomatis menghasilkan URL HTTPS publik `https://cmnty.web.id/t/<slug>/`.

---

### Skenario B — VPS IP Publik Penuh (Auto-HTTPS Wildcard Langsung `:80/:443`)

Gunakan skenario ini apabila VPS memiliki IP publik **dedicated** (trafik port `80` & `443` langsung masuk ke VM Anda, bukan Nginx milik host):

1. Set `AUTO_HTTPS=true`, `CMNTY_TUNNEL_DOMAIN=cmnty.web.id`, `ACME_EMAIL=admin@cmnty.web.id`, dan `CLOUDFLARE_DNS_TOKEN` asli pada `/opt/cmnty-tunnel/.env`.
2. Izinkan binary `node` membuka port `< 1024` tanpa harus berjalan sebagai user `root` dan buka firewall:
   ```bash
   sudo setcap 'cap_net_bind_service=+ep' "$(command -v node)"
   sudo ufw allow 22/tcp
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw enable
   ```
3. Uji coba jalankan server:
   - **Mode lengkap (halaman root + server tunnel):**
     ```bash
     npm --prefix /opt/cmnty-tunnel start
     ```
   - **Mode Edge-Only (hanya endpoint HTTP/WS & JSON tanpa halaman HTML):**
     ```bash
     npm --prefix /opt/cmnty-tunnel run edge -- \
       --domain cmnty.web.id \
       --https \
       --email admin@cmnty.web.id \
       --cf-token "<CLOUDFLARE_DNS_TOKEN>"
     ```
     Opsi tambahan `edge`: `--port <port>`, `--token <secret>`, `--staging`.

---

### Skenario C — VPS IP Publik di Belakang Nginx Reverse Proxy + Certbot Wildcard

Gunakan skenario ini apabila port `80` dan `443` telah digunakan oleh Nginx untuk layanan lain pada VPS yang sama.

1. Tulis ulang `/opt/cmnty-tunnel/.env` dengan `AUTO_HTTPS=false`:
   ```bash
   cat <<'EOF' | sudo tee /opt/cmnty-tunnel/.env >/dev/null
   NODE_ENV=production
   PORT=3000
   AUTO_HTTPS=false
   CMNTY_TUNNEL_DOMAIN=cmnty.web.id
   CMNTY_TUNNEL_AUTH_TOKEN=ganti_dengan_string_acak_minimal_32_karakter
   EOF
   sudo chmod 600 /opt/cmnty-tunnel/.env
   ```
2. Pasang Nginx, Certbot, buat kredensial Cloudflare, dan terbitkan sertifikat wildcard:
   ```bash
   sudo apt install -y nginx certbot python3-certbot-dns-cloudflare

   cat <<'EOF' | sudo tee /root/.cloudflare.ini >/dev/null
   dns_cloudflare_api_token = isi_token_dns_cloudflare_anda
   EOF
   sudo chmod 600 /root/.cloudflare.ini

   sudo certbot certonly \
     --dns-cloudflare \
     --dns-cloudflare-credentials /root/.cloudflare.ini \
     -d cmnty.web.id -d "*.cmnty.web.id"
   ```
3. Buat konfigurasi Nginx `/etc/nginx/sites-available/cmntytunnel.conf` dengan `cat`:
   ```bash
   cat <<'EOF' | sudo tee /etc/nginx/sites-available/cmntytunnel.conf >/dev/null
   server {
       listen 80;
       server_name cmnty.web.id *.cmnty.web.id;
       return 301 https://$host$request_uri;
   }

   server {
       listen 443 ssl http2;
       server_name cmnty.web.id *.cmnty.web.id;

       ssl_certificate     /etc/letsencrypt/live/cmnty.web.id/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/cmnty.web.id/privkey.pem;

       client_max_body_size 100m;

       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_http_version 1.1;

           # Wajib untuk koneksi WebSocket CLI (/_tunnel/connect) & WS aplikasi lokal
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";

           # Wajib meneruskan Host asli agar routing *.cmnty.web.id terbaca
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;

           proxy_read_timeout 3600s;
           proxy_send_timeout 3600s;
       }
   }
   EOF
   ```
4. Aktifkan konfigurasi & reload Nginx:
   ```bash
   sudo ln -sf /etc/nginx/sites-available/cmntytunnel.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   ```

---

### Skenario D — VPS / VM Tanpa IP Publik atau Tanpa Panel Wildcard (via `cloudflared`)

Anda dapat menjalankan Cmnty Tunnel pada VPS NAT, VM lokal, atau server tanpa IP publik menggunakan **Cloudflare Tunnel (`cloudflared`)**, karena seluruh trafik masuk diteruskan melalui koneksi keluar (*outbound*) menuju jaringan Cloudflare.

1. Buat `/opt/cmnty-tunnel/.env` dengan `AUTO_HTTPS=false`:
   ```bash
   cat <<'EOF' | sudo tee /opt/cmnty-tunnel/.env >/dev/null
   NODE_ENV=production
   PORT=3000
   AUTO_HTTPS=false
   CMNTY_TUNNEL_DOMAIN=cmnty.web.id
   CMNTY_TUNNEL_AUTH_TOKEN=ganti_dengan_string_acak_minimal_32_karakter
   EOF
   sudo chmod 600 /opt/cmnty-tunnel/.env
   ```

2. Pasang `cloudflared` di VPS:
   ```bash
   curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
   echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
   sudo apt update && sudo apt install -y cloudflared
   ```

3. Hubungkan Tunnel ke Cloudflare (pilih salah satu cara):

   - **Metode 1 — Melalui Dashboard Cloudflare Zero Trust (Direkomendasikan):**
     1. Buka **Cloudflare Zero Trust -> Networks -> Tunnels -> Create a tunnel -> pilih Cloudflared**.
     2. Beri nama tunnel (misal `cmnty-edge`), lalu jalankan perintah `sudo cloudflared service install <TOKEN>` di terminal VPS.
     3. Pada tab **Public Hostname**, tambahkan dua rute:
        - Hostname `cmnty.web.id` -> Service `HTTP` -> URL `127.0.0.1:3000`
        - Hostname `*.cmnty.web.id` -> Service `HTTP` -> URL `127.0.0.1:3000`

   - **Cara 2 — Melalui CLI `cloudflared` + `cat`:**
     ```bash
     cloudflared tunnel login
     cloudflared tunnel create cmnty-edge
     cloudflared tunnel route dns cmnty-edge cmnty.web.id
     cloudflared tunnel route dns cmnty-edge "*.cmnty.web.id"

     sudo mkdir -p /etc/cloudflared
     cat <<'EOF' | sudo tee /etc/cloudflared/config.yml >/dev/null
     tunnel: <UUID_TUNNEL_ANDA>
     credentials-file: /root/.cloudflared/<UUID_TUNNEL_ANDA>.json

     ingress:
       - hostname: cmnty.web.id
         service: http://127.0.0.1:3000
       - hostname: "*.cmnty.web.id"
         service: http://127.0.0.1:3000
       - service: http_status:404
     EOF

     sudo cloudflared service install
     sudo systemctl enable --now cloudflared
     ```

4. **Pengaturan Wajib di Cloudflare Dashboard:**
   - Buka **SSL/TLS -> Overview**: pilih mode **Full** (hindari *Full (Strict)* karena backend lokal port `3000` berjalan di HTTP).
   - Buka **Network**: pastikan **WebSockets** dalam kondisi **ON**.
   - **Batasan Wildcard SSL Cloudflare:** Cloudflare Universal SSL mendukung wildcard satu tingkat (`*.cmnty.web.id`). Penggunaan subdomain dua tingkat (`*.tunnel.cmnty.web.id`) memerlukan *Cloudflare Advanced Certificate Manager*.

---

## 7. Menjalankan Permanen di Background (`systemd`)

Buat file `/etc/systemd/system/cmntytunnel.service` langsung dengan `cat`:

```bash
cat <<'EOF' | sudo tee /etc/systemd/system/cmntytunnel.service >/dev/null
[Unit]
Description=Cmnty Tunnel Server
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/cmnty-tunnel
ExecStart=/usr/bin/node /opt/cmnty-tunnel/server.ts
Restart=always
RestartSec=3
Environment=NODE_ENV=production
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
EOF
```

*(Apabila menggunakan Node `< 22.18`, ganti baris `ExecStart` di atas menjadi `/usr/bin/npx --prefix /opt/cmnty-tunnel tsx /opt/cmnty-tunnel/server.ts`.)*

Aktifkan, jalankan, dan pantau statusnya:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now cmntytunnel
sudo systemctl status cmntytunnel

# Melihat log real-time:
sudo journalctl -u cmntytunnel -f
```

---

## 8. Monitoring Admin & Keamanan

### Endpoint Administrasi & Kesehatan
- **Health Check Publik**:
  ```bash
  curl -s https://cmnty.web.id/_tunnel/health
  ```
  Mengembalikan `{ "ok": true, "service": "cmntytunnel-edge", "activeTunnels": 0, "uptimeSeconds": 120 }`.

- **Status Publik (Tanpa Kebocoran Data)**:
  ```bash
  curl -s https://cmnty.web.id/_tunnel/status
  ```
  Bagi publik, endpoint ini hanya menampilkan `{ "ok": true, "activeCount": <jumlah> }` tanpa daftar URL atau slug tunnel yang sedang aktif.

- **Daftar Lengkap Tunnel Aktif (Khusus Admin)**:
  ```bash
  curl -s -H "Authorization: Bearer <CMNTY_TUNNEL_AUTH_TOKEN>" \
    https://cmnty.web.id/_tunnel/status
  ```
  Mengembalikan detail seluruh tunnel aktif (`slug`, `domain`, `url`, `latencyMs`, `requestsHandled`, `connectedSince`).

### Perlindungan Produksi
- Ketika `NODE_ENV=production`, seluruh permintaan HTTP menuju `/src/*`, `/cli/*`, `/server.ts`, dan `/.tunnel-certs/*` otomatis diblokir dengan `404 Not Found`.
- Mengaktifkan `CMNTY_TUNNEL_AUTH_TOKEN` mewajibkan setiap pengguna menyertakan `--token <secret>` saat menjalankan `cmnty tunnel` atau `cmnty start`, sehingga server Anda terlindungi dari akses tanpa izin.

---

## 9. Panduan Penggunaan CLI (Untuk Pengguna / Client)

Perintah CLI berikut dijalankan **di terminal komputer atau server client** yang memiliki layanan lokal untuk diekspos (tidak perlu dipasang di VPS Edge Server, kecuali untuk pengujian lokal). Setiap tunnel otomatis memperoleh nama slug acak yang unik.

### Instalasi CLI
```bash
curl -fsSL https://cmnty.web.id/_tunnel/install.sh | bash
```
Skrip instalasi akan:
1. Memeriksa versi Node.js lokal (otomatis memasang Node.js v22 LTS ke direktori terisolasi jika belum tersedia atau versi `< 20`).
2. Mengunduh bundel `cmntytunnel.cjs` dengan alamat WebSocket server yang sudah tertanam otomatis.
3. Memasang perintah global `cmnty` dan `cmntytunnel` di `/usr/local/bin` (atau `~/.local/bin` jika non-root).

### Menjalankan dan Mengelola Tunnel

* **Membuat Tunnel Baru:**
  ```bash
  cmnty tunnel --url http://localhost:8080
  cmnty tunnel --port 3200 --name layanan-web
  ```
* **Multi-Layanan HTTP:**
  ```bash
  cmnty tunnel --url http://127.0.0.1:3200 --url http://127.0.0.1:8080
  cmnty tunnel --url 3200,5173,8080 --name kumpulan-layanan
  ```
* **Menonaktifkan dan Mengaktifkan Kembali:**
  ```bash
  cmnty stop <id|pid|nama|all>      # Menonaktifkan tunnel aktif
  cmnty start <id|pid|nama|all>     # Mengaktifkan kembali tunnel yang dihentikan dengan cmnty stop
  ```
* **Manajemen Proses:**
  ```bash
  cmnty list                        # Menampilkan daftar tunnel aktif dan nonaktif
  cmnty logs [id|pid|nama] -n 100   # Menampilkan 100 baris log terakhir
  cmnty remove <id|pid|nama|all>    # Menghapus riwayat tunnel nonaktif
  cmnty version                     # Menampilkan versi CLI
  cmnty --help                      # Menampilkan dokumentasi bantuan
  ```

### Daftar Parameter CLI
| Flag | Keterangan | Contoh |
| :--- | :--- | :--- |
| `-u, --url <url>` | Alamat origin lokal atau nomor port; mendukung koma dan pengulangan flag | `--url 3200 --url 8080` atau `--url 3200,8080` |
| `-p, --port <port>` | Alias untuk `--url` apabila hanya mencantumkan nomor port | `-p 3200` |
| `--name <label>` | Label identifikasi untuk `list`, `stop`, `start`, `logs`, dan `remove` | `--name layanan-utama` |
| `--domain <domain>` | Menentukan domain apabila server mengelola lebih dari satu domain | `--domain cmnty.web.id` |
| `--edge <ws-url>` | Menentukan alamat WebSocket server tujuan | `--edge wss://cmnty.web.id/_tunnel/connect` |
| `--token <secret>` | Token autentikasi apabila server menerapkan `CMNTY_TUNNEL_AUTH_TOKEN` | `--token <token_anda>` |
| `--no-tls-verify` | Menonaktifkan verifikasi sertifikat TLS untuk origin HTTPS lokal | `--url https://localhost:8443 --no-tls-verify` |
| `-V, --verbose` | Menampilkan log status koneksi dan permintaan HTTP (bawaan hanya URL publik) | `cmnty tunnel --url 3200 --verbose` |
| `-n, --lines <jumlah>` | Jumlah baris log pada perintah `cmnty logs` | `cmnty logs -n 100` |
| `-v, --version` | Menampilkan versi Cmnty Tunnel CLI | `cmnty --version` |
| `-h, --help` | Menampilkan dokumentasi bantuan CLI | `cmnty --help` |

### Menghapus CLI dari Komputer Client
```bash
sudo rm -rf /usr/local/bin/cmnty /usr/local/bin/cmntytunnel /usr/local/lib/cmntytunnel /usr/local/lib/cmntytunnel-node
# Jika dipasang sebagai non-root:
rm -rf ~/.local/bin/cmnty ~/.local/bin/cmntytunnel ~/.local/lib/cmntytunnel ~/.local/lib/cmntytunnel-node
```

---

## 10. Troubleshooting

| Masalah | Penyebab Umum | Solusi |
| :--- | :--- | :--- |
| `ERR_SSL_UNRECOGNIZED_NAME_ALERT` pada `https://<slug>.cmnty.web.id` | `CMNTY_TUNNEL_DOMAIN` aktif, tetapi reverse proxy (mis. panel Domain web KmerHosting) hanya menyediakan SSL untuk `cmnty.web.id` tanpa wildcard `*` | Hapus `CMNTY_TUNNEL_DOMAIN` dari `.env` agar menggunakan URL `https://cmnty.web.id/t/<slug>/` (Skenario A), atau gunakan `cloudflared` (Skenario D) untuk wildcard subdomain. |
| `cmnty: command not found` di VPS server | CLI dipasang di komputer client, bukan di VPS Edge Server | Jalankan `cmnty tunnel` pada komputer client, atau jalankan skrip `install.sh` terlebih dahulu apabila pengujian dilakukan dari VPS yang sama. |
| `SyntaxError` atau tipe TypeScript gagal saat `npm start` | Versi Node.js di VPS `< v22.18` | Perbarui Node.js ke versi `22 LTS` terbaru, atau ubah `ExecStart` systemd menjadi `/usr/bin/npx --prefix /opt/cmnty-tunnel tsx /opt/cmnty-tunnel/server.ts`. |
| `EACCES: permission denied 0.0.0.0:80` / `:443` | Proses non-root tidak memiliki kapabilitas port rendah | Jalankan `sudo setcap 'cap_net_bind_service=+ep' "$(command -v node)"` atau pastikan `AmbientCapabilities=CAP_NET_BIND_SERVICE` tercantum pada unit systemd. |
| Gagal terbit sertifikat `*.cmnty.web.id` | Izin `CLOUDFLARE_DNS_TOKEN` tidak sesuai atau proxy Cloudflare aktif | Pastikan token memiliki izin `Zone:DNS:Edit` untuk domain target, dan atur `ACME_STAGING=true` saat pengujian untuk menghindari batas laju Let's Encrypt. |
| `cmnty tunnel` gagal terhubung ke WebSocket | Reverse proxy tidak meneruskan header `Upgrade`/`Connection` | Pastikan direktif `proxy_set_header Upgrade` dan `Connection "upgrade"` terpasang pada Nginx, atau aktifkan *WebSockets* pada dashboard Cloudflare. |
| `Too Many Redirects` di mode `cloudflared` | Pengaturan SSL Cloudflare bertentangan dengan `AUTO_HTTPS` | Pastikan `AUTO_HTTPS=false` pada `.env` saat menggunakan `cloudflared` atau Nginx, serta atur mode SSL/TLS Cloudflare ke **Full**. |

---

## Pengujian Pengembangan (Developer)

```bash
# Validasi tipe TypeScript
npm --prefix /opt/cmnty-tunnel run lint

# Build halaman statis + bundel CLI klien
npm --prefix /opt/cmnty-tunnel run build

# Jalankan seluruh unit test & pengujian E2E tunnel
npx --prefix /opt/cmnty-tunnel tsx --test /opt/cmnty-tunnel/src/tunnel/protocol.test.ts /opt/cmnty-tunnel/src/tunnel/e2e.test.ts
```
