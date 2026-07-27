# GeoDashboard Anomali Bidang Tanah — ATR/BPN (Laravel + React, satu aplikasi)

Aplikasi deteksi anomali bidang tanah ATR/BPN. Sebelumnya proyek ini terdiri
dari dua folder terpisah (`backend` Laravel API dan `frontend` React/Vite).
Sekarang keduanya **digabung menjadi satu aplikasi Laravel**: React di-build
lewat plugin resmi `laravel-vite-plugin` dan disajikan langsung oleh Laravel
(satu server, satu port, satu `.env`, satu deployment).

Struktur penting setelah digabung:

```
resources/js/     -> seluruh kode React (dulu frontend/src)
resources/css/    -> app.css (Tailwind)
resources/views/app.blade.php -> shell HTML yang me-load React via @vite
routes/web.php    -> semua route non-/api mengarah ke SPA React
routes/api.php    -> API (tidak berubah, tetap JSON + Sanctum Bearer token)
public/build/     -> hasil `npm run build` (asset React terkompilasi)
```

## Instalasi

```bash
composer install
npm install

cp .env.example .env
php artisan key:generate

# Buat database (lihat config/database.php), sesuaikan kredensial di .env
php artisan migrate --seed
```

## Menjalankan (development)

Satu perintah (server Laravel + Vite dev server berjalan bersamaan):

```bash
composer dev
```

Atau manual, dua terminal:

```bash
php artisan serve      # http://localhost:8000
npm run dev            # Vite HMR, otomatis nyambung ke tag @vite di app.blade.php
```

Buka `http://localhost:8000` — UI React dan API (`/api/*`) sama-sama dilayani
dari sini, tidak ada lagi origin/port terpisah untuk frontend.

## Menjalankan (production)

```bash
npm run build           # compile React -> public/build (sudah disertakan)
php artisan serve       # atau konfigurasi Nginx/Apache ke public/
```

## Catatan migrasi dari struktur lama

- `frontend/src/api/client.js`: base URL API sekarang default ke path relatif
  `/api` (satu origin), bukan lagi `http://localhost:8000/api`.
- CORS di `config/cors.php` praktis tidak dipakai lagi di production (satu
  origin), hanya relevan kalau menjalankan `npm run dev` terpisah dari
  `php artisan serve` saat development.
- Folder `frontend/` yang lama sudah tidak diperlukan lagi — semuanya kini
  ada di dalam proyek Laravel ini.
