# Sistem E-book Metro Institute

Tiga landing page e-book gratis, satu backend Node.js, satu database SQLite, dan email otomatis dari Gmail.
Target hosting: `https://ebook.metroinstitute.site`

Panduan lengkap untuk serah terima ada di dokumen "Serah Terima Sistem E-book Metro Institute".

## Alur

1. Pengunjung mengisi form di salah satu landing page (A, B, C).
2. `POST /api/lead` memeriksa data, mengirim email berisi link unduh e-book sesuai judul, lalu menyimpan lead ke `data/leads.db`.
3. Pengunjung diarahkan ke `/terima-kasih?v=<varian>&utm_...`.
4. Pemilik membuka `/admin` untuk melihat, mengekspor ke Excel, dan menghapus lead.

## Struktur

```
server.js                   backend (Express, Nodemailer, SQLite, ExcelJS)
public/index.html           landing A: The AI Career Playbook            -> /
public/b.html               landing B: Will AI Replace You?              -> /b
public/c.html               landing C: Lulus Kuliah, Siap Kerja di Era AI? -> /c
public/terima-kasih.html    halaman terima kasih (sama untuk A/B/C)        -> /terima-kasih
admin/login.html            login admin                                  -> /admin/login
admin/index.html            daftar lead, export Excel, hapus             -> /admin
templates/email-ebook.html  isi email (HTML)
templates/email-ebook.txt   isi email (teks biasa)
data/                       database leads.db (dibuat otomatis, WAJIB dibackup)
.env.example                contoh konfigurasi
```

## Menjalankan

Butuh Node.js 18, 20, atau 22.

```bash
npm install
cp .env.example .env      # isi SMTP_PASS, ADMIN_PASSWORD, SESSION_SECRET
npm start                 # http://localhost:3000
```

Kosongkan `SMTP_HOST` untuk mode uji: email tidak dikirim, email terakhir bisa dilihat di `/admin/outbox` (setelah login).

## Endpoint

| Method | Path | Fungsi |
|---|---|---|
| POST | `/api/lead` | terima form (urlencoded atau JSON). Balas JSON `{ok, redirect}` kalau header `Accept: application/json`, selain itu redirect 303 |
| GET | `/admin` | halaman admin (perlu login) |
| GET | `/admin/api/leads?varian=A` | daftar lead JSON (perlu login) |
| POST | `/admin/api/leads/delete` | hapus: `{"ids":[1,2]}` atau `{"all":true,"varian":"B"}` (perlu login, Content-Type JSON) |
| GET | `/admin/export.xlsx?varian=A` | unduh Excel (perlu login) |
| GET | `/healthz` | cek server hidup |

## Deploy singkat (VPS)

```bash
npm ci --omit=dev
npm install -g pm2
pm2 start server.js --name metro-ebook
pm2 save && pm2 startup
```

Nginx reverse proxy `ebook.metroinstitute.site` -> `127.0.0.1:3000`, HTTPS dengan Certbot. Contoh konfigurasi ada di dokumen serah terima.

## Mengubah isi

- Isi email: `templates/email-ebook.html` dan `.txt`, lalu restart.
- Link e-book, link Lynk, jam, harga: `.env`, lalu restart.
- Judul varian: konstanta `JUDUL` di `server.js` dan di script `public/terima-kasih.html`.
